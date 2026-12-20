// 图片类型按文件头识别（不信任前端声明的 MIME），与旧图片上传接口同一套校验
export function detectImageType(
  buffer: Buffer,
): { extension: string; mime: string } | null {
  if (
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return { extension: "png", mime: "image/png" };
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255)
    return { extension: "jpg", mime: "image/jpeg" };
  if (/^GIF8[79]a$/.test(buffer.subarray(0, 6).toString()))
    return { extension: "gif", mime: "image/gif" };
  if (
    buffer.subarray(0, 4).toString() === "RIFF" &&
    buffer.subarray(8, 12).toString() === "WEBP"
  )
    return { extension: "webp", mime: "image/webp" };
  return null;
}
