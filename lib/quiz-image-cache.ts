import { MAX_QUIZ_IMAGE_BYTES } from "./course-quiz-images";

type Source = string | File;
type Snapshot = { url?: string; failed?: boolean };
type Entry = {
  snapshot: Snapshot;
  controller: AbortController;
  bytes: number;
  demanded: boolean;
  url?: string;
  decoded?: HTMLImageElement;
  preparation?: Promise<void>;
};
const EMPTY: Snapshot = {};
const MAX_CACHED_BYTES = 20 * 1024 * 1024;
const MAX_DOWNLOADS = 2;

export class QuizImageCache {
  private entries = new Map<Source, Entry>();
  private listeners = new Set<() => void>();
  private running = new Set<Entry>();
  private order: Source[] = [];
  private current?: Source;

  constructor(
    private request: (
      params: Record<string, string>,
      init?: RequestInit,
    ) => Promise<Response>,
  ) {}

  get(source: Source) {
    const entry = this.entries.get(source);
    return entry?.snapshot.failed && !entry.demanded
      ? EMPTY
      : (entry?.snapshot ?? EMPTY);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify() {
    for (const listener of this.listeners) listener();
  }

  load(source: Source) {
    this.current = source;
    const entry = this.entries.get(source);
    if (entry) {
      if (entry.snapshot.failed && !entry.demanded) {
        this.retry(source);
        return;
      }
      entry.demanded = true;
      this.entries.delete(source);
      this.entries.set(source, entry);
      if (entry.url)
        void this.prepare(source, entry).catch(() => {
          if (this.entries.get(source) === entry) this.fail(source);
        });
      if (
        entry.snapshot.url ||
        entry.snapshot.failed ||
        this.running.has(entry)
      )
        return;
    } else this.entries.set(source, this.newEntry(true));
    if (this.running.size >= MAX_DOWNLOADS) {
      for (const [id, pending] of this.entries) {
        if (id !== source && this.running.has(pending)) {
          this.remove(id);
          break;
        }
      }
    }
    this.pump();
  }

  plan(
    sources: readonly string[],
    current: string | null = sources[0] ?? null,
  ) {
    this.order = [...new Set(sources)];
    this.current = current ?? undefined;
    for (const [source, entry] of this.entries) {
      if (this.near(source)) {
        if (entry.url)
          void this.prepare(source, entry).catch(() => {
            if (this.entries.get(source) === entry) this.fail(source);
          });
      } else entry.decoded = undefined;
    }
    this.pump();
  }

  private near(source: Source) {
    return (
      source === this.current ||
      this.order.slice(0, this.current ? 3 : 2).includes(source)
    );
  }

  private newEntry(demanded = false): Entry {
    return {
      snapshot: EMPTY,
      controller: new AbortController(),
      bytes: 0,
      demanded,
    };
  }

  private get bytes() {
    let bytes = 0;
    for (const entry of this.entries.values()) bytes += entry.bytes;
    return bytes;
  }

  private pending(entry: Entry | undefined) {
    return (
      !entry ||
      (!this.running.has(entry) && !entry.url && !entry.snapshot.failed)
    );
  }

  private pump() {
    while (this.running.size < MAX_DOWNLOADS) {
      let source = this.current;
      let entry = source === undefined ? undefined : this.entries.get(source);
      if (source === undefined || !entry || !this.pending(entry)) {
        // Reserve a full allowed image for each in-flight download.
        if (
          this.bytes + (this.running.size + 1) * MAX_QUIZ_IMAGE_BYTES >
          MAX_CACHED_BYTES
        )
          return;
        source = this.order.find((id) => this.pending(this.entries.get(id)));
        if (source === undefined) return;
        entry = this.entries.get(source) ?? this.newEntry();
        this.entries.set(source, entry);
      }
      this.running.add(entry);
      void this.download(source!, entry);
    }
  }

  private async prepare(source: Source, entry: Entry) {
    if (entry.decoded || !entry.url) return;
    if (entry.preparation) return entry.preparation;
    const image = new Image();
    if (typeof image.decode !== "function") return;
    image.src = entry.url;
    entry.preparation = image
      .decode()
      .then(() => {
        if (this.entries.get(source) === entry && this.near(source))
          entry.decoded = image;
      })
      .finally(() => {
        entry.preparation = undefined;
      });
    return entry.preparation;
  }

  private async download(source: Source, entry: Entry) {
    try {
      const blob =
        typeof source === "string"
          ? await this.request(
              { id: source },
              { signal: entry.controller.signal },
            ).then((response) => response.blob())
          : source;
      if (entry.controller.signal.aborted || this.entries.get(source) !== entry)
        return;
      if (blob.size > MAX_QUIZ_IMAGE_BYTES)
        throw new Error("INVALID_QUIZ_IMAGE");
      for (const [id, cached] of this.entries) {
        if (this.bytes + blob.size <= MAX_CACHED_BYTES) break;
        if (id !== source && id !== this.current && !this.running.has(cached))
          this.remove(id);
      }
      entry.bytes = blob.size;
      entry.url = URL.createObjectURL(blob);
      if (this.near(source)) await this.prepare(source, entry);
      if (entry.controller.signal.aborted || this.entries.get(source) !== entry)
        return;
      entry.snapshot = { url: entry.url };
    } catch {
      if (entry.controller.signal.aborted || this.entries.get(source) !== entry)
        return;
      this.fail(source);
    } finally {
      this.running.delete(entry);
      this.notify();
      this.pump();
    }
  }

  fail(source: Source) {
    const entry = this.entries.get(source);
    if (!entry) return;
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.url = undefined;
    entry.bytes = 0;
    entry.decoded = undefined;
    entry.snapshot = { failed: true };
    this.notify();
  }

  retry(source: Source) {
    this.remove(source);
    this.load(source);
    this.notify();
  }

  private remove(source: Source) {
    const entry = this.entries.get(source);
    if (!entry) return;
    this.entries.delete(source);
    entry.controller.abort();
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.decoded = undefined;
  }

  dispose() {
    this.order = [];
    this.current = undefined;
    for (const source of this.entries.keys()) this.remove(source);
    this.running.clear();
    this.notify();
  }
}
