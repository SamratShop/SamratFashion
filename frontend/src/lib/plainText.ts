/**
 * Server-safe plain-text extractor for product descriptions.
 *
 * Separated from `sanitizeHtml.ts` (`isomorphic-dompurify` / `jsdom`) so SSR
 * components that only render plain-text React nodes never pull `jsdom` or
 * `@exodus/bytes` into serverless function bundles.
 */
const DROP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "svg",
  "math",
  "noscript",
  "template",
]);

function findTagEnd(input: string, startIndex: number): number {
  let quote: string | null = null;
  for (let i = startIndex; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function stripTagsOnce(html: string): string {
  const out: string[] = [];
  const len = html.length;
  let i = 0;
  let dropDepth = 0;
  let dropTag = "";

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (dropDepth === 0) out.push(html.slice(i));
      break;
    }

    if (lt > i && dropDepth === 0) {
      out.push(html.slice(i, lt));
    }

    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    const gt = findTagEnd(html, lt + 1);
    if (gt === -1) {
      break;
    }

    const inner = html.slice(lt + 1, gt).trim();
    const isClosing = inner.startsWith("/");
    const body = isClosing ? inner.slice(1).trim() : inner;
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(body);

    if (tagMatch) {
      const tagName = tagMatch[1].toLowerCase();
      if (dropDepth > 0) {
        if (tagName === dropTag) {
          if (isClosing) {
            dropDepth--;
            if (dropDepth === 0) dropTag = "";
          } else if (!inner.endsWith("/")) {
            dropDepth++;
          }
        }
      } else if (!isClosing && DROP_CONTENT_TAGS.has(tagName) && !inner.endsWith("/")) {
        dropDepth = 1;
        dropTag = tagName;
      }
    }

    i = gt + 1;
  }

  return out.join("");
}

/**
 * Strips all HTML tags (including <script>, <style>, <iframe>) from a
 * product description before plain-text splitting/rendering on the PDP.
 */
export function stripProductDescriptionTags(html: string): string {
  if (!html) return "";
  let prev = "";
  let current = html;
  while (current !== prev) {
    prev = current;
    current = stripTagsOnce(current);
  }
  return current;
}
