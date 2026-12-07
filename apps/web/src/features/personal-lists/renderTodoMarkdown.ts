import DOMPurify from "dompurify";
import { Marked } from "marked";
import { isSafeTodoLink } from "./todo-markdown";

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const parser = new Marked({ gfm: true, async: false });
parser.use({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    image: ({ text }) => escapeHtml(text),
    link({ href, tokens }) {
      const text = this.parser.parseInline(tokens);
      if (!isSafeTodoLink(href)) return text;
      const external = /^https?:\/\//i.test(href)
        ? ' target="_blank" rel="noopener noreferrer"'
        : "";
      return (
        '<a href="' + escapeHtml(href) + '"' + external + ">" + text + "</a>"
      );
    },
  },
});

export function renderTodoMarkdown(source: string, inline = false) {
  const html = (
    inline ? parser.parseInline(source) : parser.parse(source)
  ) as string;
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "em",
      "del",
      "code",
      "pre",
      "blockquote",
      "ul",
      "ol",
      "li",
      "a",
      "h1",
      "h2",
      "h3",
      "h4",
      "hr",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
    ],
    ALLOWED_ATTR: ["href", "title", "target", "rel"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}
