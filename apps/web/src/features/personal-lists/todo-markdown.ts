export function isSafeTodoLink(value: string) {
  return (
    !/[\\\u0000-\u0020\u007f]/.test(value) &&
    /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i.test(value)
  );
}

export function entryPreview(source: string) {
  const clean = (line: string) =>
    line
      .replace(/^\s*(?:#{1,6}\s+|[-+*]\s+(?:\[[ xX]\]\s*)?)/, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]*>/g, "")
      .replace(/[\x60*_~]/g, "")
      .trim();
  const lines = source
    .split(/\r\n|\r|\n/)
    .filter((line) => !/^\s*(?:\x60{3,}|~{3,})/.test(line))
    .map(clean)
    .filter(Boolean);
  const first = lines[0] ?? "";
  return {
    title: first.slice(0, 80) || "未命名待办",
    excerpt: (first.slice(80) + " " + lines.slice(1).join(" "))
      .trim()
      .slice(0, 180),
  };
}

export function appendRequirementLink(
  source: string,
  requirement: { id: number; requirementNo: string; name: string },
): string | null {
  if (!Number.isSafeInteger(requirement.id) || requirement.id < 1) return null;
  let fence: { char: string; length: number } | null = null;
  for (const line of source.split(/\r\n|\r|\n/)) {
    const match = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    if (!fence) fence = { char: match[1]![0]!, length: match[1]!.length };
    else if (
      match[1]![0] === fence.char &&
      match[1]!.length >= fence.length &&
      !match[2]!.trim()
    )
      fence = null;
  }
  if (fence) return null;
  const escape = (value: string) =>
    value
      .replace(/[\r\n]+/g, " ")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/[\\[\]]/g, "\\$&");
  const label =
    "#" +
    escape(requirement.requirementNo.replace(/^#/, "")) +
    " " +
    escape(requirement.name);
  const newline = source.match(/\r\n|\n|\r/)?.[0] ?? "\n";
  const separator =
    !source || source.endsWith(newline + newline)
      ? ""
      : /[\r\n]$/.test(source)
        ? newline
        : newline + newline;
  return (
    source + separator + "[" + label + "](/requirements/" + requirement.id + ")"
  );
}
