"use client";

import { Component, createRef, useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  MessageScrollerContent,
  MessageScrollerItem,
} from "@/components/ui/message-scroller";

export const CHAT_PAGE_SIZE = 40;

type HistoryProps = { children: ReactNode };
type ReadingPosition = {
  viewport: HTMLElement;
  message: HTMLElement;
  offset: number;
};

export class ChatMessageHistory extends Component<HistoryProps> {
  private content = createRef<HTMLDivElement>();

  // React's pre-mutation snapshot also covers replaced day markers and loading rows.
  getSnapshotBeforeUpdate(): ReadingPosition | null {
    const content = this.content.current;
    const viewport = content?.parentElement;
    if (
      !content ||
      !viewport ||
      viewport.clientHeight === 0 ||
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1
    ) {
      return null;
    }
    const bounds = viewport.getBoundingClientRect();
    for (const message of content.querySelectorAll<HTMLElement>(
      "[data-chat-message]",
    )) {
      const rect = message.getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) {
        return { viewport, message, offset: rect.top - bounds.top };
      }
    }
    return null;
  }

  componentDidUpdate(
    _previousProps: HistoryProps,
    _previousState: unknown,
    position: ReadingPosition | null,
  ) {
    if (
      !position ||
      !position.message.isConnected ||
      position.viewport.clientHeight === 0 ||
      !this.content.current?.contains(position.message) ||
      this.content.current?.parentElement !== position.viewport
    ) {
      return;
    }
    const offset =
      position.message.getBoundingClientRect().top -
      position.viewport.getBoundingClientRect().top;
    const delta = offset - position.offset;
    // Native scroll anchoring may already have preserved the position.
    if (Math.abs(delta) > 0.5) position.viewport.scrollTop += delta;
  }

  render() {
    return (
      <MessageScrollerContent ref={this.content} className="gap-1 px-3 py-4">
        {this.props.children}
      </MessageScrollerContent>
    );
  }
}

export function ChatLoadEarlier({
  status,
  loadMore,
}: {
  status: "CanLoadMore" | "LoadingMore";
  loadMore: (count: number) => void;
}) {
  const t = useTranslations("classroom");
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = sentinel.current;
    const viewport = target?.closest<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    );
    if (status !== "CanLoadMore" || !target || !viewport) return;

    let disposed = false;
    let requested = false;
    let previousHeight = -1;
    let observer: IntersectionObserver | undefined;
    const observe = () => {
      const height = viewport.clientHeight;
      if (disposed || requested || height === previousHeight) return;
      previousHeight = height;
      observer?.disconnect();
      if (height === 0) return;
      observer = new IntersectionObserver(
        (entries) => {
          if (
            disposed ||
            requested ||
            viewport.clientHeight === 0 ||
            !entries.some((entry) => entry.isIntersecting)
          )
            return;
          requested = true;
          observer?.disconnect();
          loadMore(CHAT_PAGE_SIZE);
        },
        { root: viewport, rootMargin: `${height}px 0px 0px 0px` },
      );
      observer.observe(target);
    };
    observe();
    const resize = new ResizeObserver(observe);
    resize.observe(viewport);
    return () => {
      disposed = true;
      observer?.disconnect();
      resize.disconnect();
    };
  }, [loadMore, status]);

  return (
    <MessageScrollerItem messageId="load-earlier-messages">
      <div ref={sentinel} className="flex justify-center">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={status === "LoadingMore"}
          onClick={() => loadMore(CHAT_PAGE_SIZE)}
          className="text-muted-foreground"
        >
          {status === "LoadingMore" && (
            <LoaderCircle className="animate-spin" />
          )}
          {t("loadEarlierMessages")}
        </Button>
      </div>
    </MessageScrollerItem>
  );
}
