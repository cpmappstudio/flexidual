export async function optimizeUploadImage(
  file: File,
  { maxDimension = 1920, quality = 0.85, type = "image/webp" } = {},
): Promise<File> {
  if (
    !file.type.startsWith("image/") ||
    typeof createImageBitmap === "undefined"
  )
    return file;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(
        1,
        maxDimension / Math.max(bitmap.width, bitmap.height),
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) return file;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, type, quality),
      );
      if (
        !blob ||
        blob.type !== type ||
        blob.size === 0 ||
        blob.size >= file.size
      )
        return file;
      return new File(
        [blob],
        `${file.name.replace(/\.[^.]+$/, "").slice(0, 175)}.${type.slice("image/".length)}`,
        { type: blob.type },
      );
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}
