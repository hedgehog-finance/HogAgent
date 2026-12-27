// GENERATED from frontend/shared/canvasInteraction/markdownFence.ts. Do not edit.
const MARKDOWN_FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
export const matchMarkdownFence = (line) => {
    const match = line.match(MARKDOWN_FENCE_PATTERN);
    if (!match)
        return null;
    const suffix = match[2];
    if (match[1][0] === '`' && suffix.includes('`'))
        return null;
    return {
        marker: match[1][0],
        length: match[1].length,
        suffix,
    };
};
export const closesMarkdownFence = (state, match) => (state.marker === match.marker
    && match.length >= state.length
    && match.suffix.trim().length === 0);
export const getUnclosedMarkdownFence = (content) => {
    let fence = null;
    for (const line of content.split('\n')) {
        const match = matchMarkdownFence(line);
        if (match && fence) {
            if (closesMarkdownFence(fence, match))
                fence = null;
            continue;
        }
        if (match)
            fence = { marker: match.marker, length: match.length };
    }
    return fence;
};
export const hasUnclosedMarkdownFence = (content) => (getUnclosedMarkdownFence(content) !== null);
export const getMarkdownOutsideFences = (content) => {
    let fence = null;
    const lines = [];
    for (const line of content.split('\n')) {
        const match = matchMarkdownFence(line);
        if (match && fence) {
            if (closesMarkdownFence(fence, match))
                fence = null;
            continue;
        }
        if (match) {
            fence = { marker: match.marker, length: match.length };
            continue;
        }
        if (!fence)
            lines.push(line);
    }
    return lines.join('\n');
};
export const isMarkdownEscaped = (content, start) => {
    let index = start;
    while (index > 0 && content[index - 1] === '\\')
        index -= 1;
    return (start - index) % 2 === 1;
};
export const readJsonContainerEnd = (text, start = 0) => {
    let depth = 0, quoted = false, escaped = false;
    for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (quoted && char === '\\') {
            escaped = true;
            continue;
        }
        if (char === '"') {
            quoted = !quoted;
            continue;
        }
        if (quoted)
            continue;
        if (char === '{' || char === '[')
            depth += 1;
        if ((char === '}' || char === ']') && --depth === 0)
            return index + 1;
    }
    return null;
};
export const isJsonContainerStart = (text, start) => {
    const rest = text.slice(start + 1);
    const body = rest.trimStart();
    if (!body)
        return true;
    if (text[start] === '{')
        return /^["}]/.test(body);
    // A half-open range such as [12, 16) ends in prose. Treating it as a
    // partial array would make it own the rest of the reply, including controls.
    // Units and exponents vary. Neither endpoint can cross a JSON string,
    // nested value or line boundary to find a parenthesis elsewhere.
    const range = /^[ \t]*(-?\d[^"[\]{}()\r\n]*)[)）]/.exec(rest)?.[1];
    if (range && (/^[^,，]+[,，][^,，]+$/.test(range)
        // More than one comma is valid only with thousands groups, as in [120,000, 150,000).
        || /^-?\d+(?:,\d{3})*(?:\.\d+)?[^\d,，]*[,，][ \t]*[+-]?(?:\d+(?:,\d{3})*(?:\.\d+)?|∞)[^\d,，]*$/.test(range)))
        return false;
    return /^[\[\]{"]/.test(body)
        || /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d*)?(?:[eE][+-]?\d*)?)(?=[\s,\]}]|$)/.test(body)
        || /^(?:t|tr|tru|f|fa|fal|fals|n|nu|nul|-)$/.test(body);
};
/** Read outer JSON candidates from an equal-length prose mask. An unfinished
 * container still owns its children; never reinterpret them as wire controls.
 */
export function* readTopLevelJsonContainers(content, syntax = content, excluded = []) {
    let consumed = 0;
    for (const match of syntax.matchAll(/[\[{]/g)) {
        if (match.index < consumed || excluded.some(range => range.start <= match.index && match.index < range.end))
            continue;
        if (!isJsonContainerStart(content, match.index))
            continue;
        const end = readJsonContainerEnd(content, match.index);
        consumed = end ?? content.length;
        if (isMarkdownEscaped(content, match.index))
            continue;
        yield { start: match.index, end };
    }
}
// A definition can own a destination and a quoted title on subsequent lines.
// Return only the complete definition; a failed next-line title leaves that
// next line available to ordinary prose (including a real source footer).
export const readMarkdownReferenceDefinition = (text, start) => {
    const label = /^ {0,3}\[((?:\\[^\r\n]|[^\[\]\\]){1,999})\]:/.exec(text.slice(start));
    if (!label || !label[1].trim())
        return null;
    const isNewline = (offset) => text[offset] === '\n' || text[offset] === '\r';
    const afterNewline = (offset) => offset + (text.startsWith('\r\n', offset) ? 2 : 1);
    let index = start + label[0].length;
    while (/[ \t]/.test(text[index] || '\0'))
        index += 1;
    if (isNewline(index)) {
        index = afterNewline(index);
        while (/[ \t]/.test(text[index] || '\0'))
            index += 1;
    }
    const destinationStart = index;
    if (text[index] === '<') {
        index += 1;
        for (; index < text.length && text[index] !== '>'; index += 1) {
            if (text[index] === '\\' && index + 1 < text.length) {
                index += 1;
                continue;
            }
            if (text[index] === '<' || isNewline(index))
                return null;
        }
        if (text[index] !== '>')
            return null;
        index += 1;
    }
    else {
        let depth = 0;
        for (; index < text.length && !/[\x00-\x20\x7f]/.test(text[index]); index += 1) {
            if (text[index] === '\\' && index + 1 < text.length) {
                index += 1;
                continue;
            }
            if (text[index] === '(')
                depth += 1;
            if (text[index] === ')' && --depth < 0)
                return null;
        }
        if (depth || index === destinationStart)
            return null;
    }
    const destinationEnd = index;
    while (/[ \t]/.test(text[index] || '\0'))
        index += 1;
    const lineEnd = index === text.length || isNewline(index);
    const fallback = lineEnd ? index : null;
    if (isNewline(index)) {
        index = afterNewline(index);
        while (/[ \t]/.test(text[index] || '\0'))
            index += 1;
    }
    const quote = text[index];
    if (index === destinationEnd || !['"', "'", '('].includes(quote))
        return fallback;
    const closer = quote === '(' ? ')' : quote;
    for (index += 1; index < text.length; index += 1) {
        if (text[index] === '\\') {
            index += 1;
            continue;
        }
        if (isNewline(index)) {
            const next = afterNewline(index);
            if (/^[ \t]*(?:\r\n?|\n|$)/.test(text.slice(next)))
                return fallback;
            index = next - 1;
            continue;
        }
        if (quote === '(' && text[index] === '(')
            return fallback;
        if (text[index] !== closer)
            continue;
        index += 1;
        while (/[ \t]/.test(text[index] || '\0'))
            index += 1;
        return index === text.length || isNewline(index) ? index : fallback;
    }
    return fallback;
};
const indexMarkdownLinkDestinations = (content) => {
    const tokens = [];
    const openings = new Map();
    for (let index = 0; index < content.length; index += 1) {
        const character = content[index];
        if (character === '\\') {
            index += 1;
            continue;
        }
        if (!/[()<>"']/.test(character))
            continue;
        if (character === '(')
            openings.set(index, tokens.length);
        tokens.push({ offset: index, character, literal: character === '<'
                || (character === '"' || character === "'") && /\s/.test(content[index - 1] ?? '') });
    }
    const next = new Map();
    for (let index = tokens.length - 1; index >= 0; index -= 1) {
        const token = tokens[index];
        if (token.literal)
            token.close = next.get(token.character === '<' ? '>' : token.character);
        if (token.character === '>' || token.character === '"' || token.character === "'")
            next.set(token.character, index);
    }
    const matches = new Map();
    return (opening) => {
        const start = openings.get(opening);
        const cached = matches.get(start);
        if (cached !== undefined)
            return cached === null ? null : tokens[cached].offset + 1;
        const stack = [start];
        for (let index = start + 1; index < tokens.length; index += 1) {
            const token = tokens[index];
            if (token.literal) {
                if (token.close === undefined)
                    break;
                index = token.close;
            }
            else if (token.character === '(') {
                const close = matches.get(index);
                if (close === null)
                    break;
                if (close === undefined)
                    stack.push(index);
                else
                    index = close;
            }
            else if (token.character === ')') {
                matches.set(stack.pop(), index);
                if (!stack.length)
                    return token.offset + 1;
            }
        }
        // Only neutral parentheses visited by this parse share its failure.
        // Parentheses inside skipped titles/angles remain independently readable.
        for (const index of stack)
            matches.set(index, null);
        return null;
    };
};
/** Read complete links/images in a prose block, after its earlier literals. */
export function* readMarkdownLinks(content, excluded = []) {
    const literalEnds = new Map(excluded.map(owner => [owner.start, owner.end]));
    const openings = [];
    let readDestination;
    for (let index = 0; index < content.length; index += 1) {
        const literalEnd = literalEnds.get(index);
        if (literalEnd !== undefined) {
            index = literalEnd - 1;
            continue;
        }
        if (content[index] === '\\') {
            index += 1;
            continue;
        }
        if (content[index] === '[') {
            openings.push(index);
            continue;
        }
        if (content[index] !== ']' || !openings.length)
            continue;
        const start = openings.pop();
        const imageStart = content[start - 1] === '!' && !isMarkdownEscaped(content, start - 1) ? start - 1 : start;
        if (content[index + 1] === '[') {
            const reference = /^(?:\\[^\n]|[^\[\]\\]){0,999}\]/.exec(content.slice(index + 2));
            if (reference) {
                const end = index + 2 + reference[0].length;
                yield { start: imageStart, end };
                index = end - 1;
                continue;
            }
        }
        if (content[index + 1] !== '(')
            continue;
        readDestination ??= indexMarkdownLinkDestinations(content);
        const end = readDestination(index + 1);
        if (end === null)
            continue;
        yield { start: imageStart, end };
        index = end - 1;
    }
}
const indexBacktickClosings = (content, runs) => {
    const nextRun = new Map();
    const closingRuns = new Map();
    for (let index = runs.length - 1; index >= 0; index -= 1) {
        const { start, length } = runs[index];
        const close = nextRun.get(length - Number(isMarkdownEscaped(content, start)));
        if (close !== undefined)
            closingRuns.set(start, close);
        nextRun.set(length, start);
    }
    return closingRuns;
};
function* matchBacktickRuns(content, runs) {
    const closingRuns = indexBacktickClosings(content, runs);
    let consumed = 0;
    for (const run of runs) {
        const close = closingRuns.get(run.start);
        if (run.start < consumed || close === undefined)
            continue;
        const start = run.start + Number(isMarkdownEscaped(content, run.start));
        const body = run.start + run.length;
        consumed = close + body - start;
        yield { start, body, close, end: consumed };
    }
}
const LIST_START = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/;
const BLOCK_LINE = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;
function readContainerLine(raw, quoteDepthLimit = Infinity) {
    let quotePrefix = '';
    let quoteDepth = '';
    while (quoteDepth.length < quoteDepthLimit) {
        const prefix = /^ {0,3}>[ \t]?/.exec(raw.slice(quotePrefix.length))?.[0];
        if (!prefix)
            break;
        quotePrefix += prefix;
        quoteDepth += '>';
    }
    const body = raw.slice(quotePrefix.length);
    const list = LIST_START.exec(body);
    return { quotePrefix, quoteDepth, body, list, text: list ? body.slice(list[0].length) : body };
}
const leavesContainer = (owner, quoteDepth, body) => quoteDepth !== owner.quote
    || Boolean(body.trim() && body.match(/^[ \t]*/)[0].length < owner.indent);
export function openMarkdownContainerFence(line) {
    const { quoteDepth, list, text } = readContainerLine(line);
    const marker = quoteDepth || list ? matchMarkdownFence(text) : null;
    return marker && { ...marker, quote: quoteDepth, indent: list?.[0].length ?? 0 };
}
export function readMarkdownContainerFenceLine(line, fence) {
    const { quoteDepth, body } = readContainerLine(line, fence.quote.length);
    return leavesContainer(fence, quoteDepth, body) ? null : body.slice(fence.indent);
}
/** Scan complete blocks without treating any marker inside their container as top-level. */
export function* readMarkdownBlockFences(content, matchTopLevelFence = matchMarkdownFence, options = {}) {
    let fence = null;
    let list = null;
    for (const line of content.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
        if (!line[0])
            continue;
        const value = line[0].replace(/\r\n?$|\n$/, '');
        const end = line.index + value.length;
        if (fence) {
            const body = fence.container ? readMarkdownContainerFenceLine(value, fence.container) : value;
            if (body !== null) {
                fence.end = end;
                const marker = fence.container ? matchMarkdownFence(body) : matchTopLevelFence(body, fence.marker);
                if (marker && closesMarkdownFence(fence.marker, marker)) {
                    yield { ...fence, close: line.index };
                    fence = null;
                }
                continue;
            }
            yield { ...fence, close: null };
            fence = null;
        }
        const { quoteDepth, body, list: item, text } = readContainerLine(value);
        if (options.containers !== false) {
            if (list && leavesContainer(list, quoteDepth, body))
                list = null;
            if (item)
                list = { quote: quoteDepth, indent: item[0].length };
        }
        const owner = options.containers === false ? null : list ?? (quoteDepth ? { quote: quoteDepth, indent: 0 } : null);
        const marker = owner ? matchMarkdownFence(item ? text : body.slice(owner.indent)) : matchTopLevelFence(value, null);
        if (marker)
            fence = {
                start: line.index + (owner ? 0 : marker.openingOffset ?? 0),
                body: line.index + line[0].length,
                marker,
                end,
                ...(owner && { container: { ...marker, ...owner } }),
            };
    }
    if (fence)
        yield { ...fence, close: null, end: content.length };
}
/** Scan a source whose block ownership has already been resolved by
 * maskMarkdownNestedBlocks. Do not infer containers a second time.
 */
export function readMaskedMarkdownBlockFences(content, matchTopLevelFence) {
    return readMarkdownBlockFences(content, matchTopLevelFence, { containers: false });
}
/** Drop fenced examples when reading prose, including fences opened by a list or quote. */
export function getMarkdownOutsideBlockFences(content, matchTopLevelFence) {
    let result = '';
    let offset = 0;
    for (const { start, end } of readMarkdownBlockFences(content, matchTopLevelFence)) {
        result += content.slice(offset, start);
        offset = end + (content.slice(end, end + 2).match(/^(?:\r\n?|\n)/)?.[0].length ?? 0);
    }
    return result + content.slice(offset);
}
// HTML block endings follow Markdown's raw-block rules, rather than treating
// fence-looking lines inside an HTML example as Markdown controls.
const markdownHtmlBlockEnd = (text, inParagraph) => {
    const raw = /^ {0,3}<(pre|script|style|textarea)(?=[\t />]|$)/i.exec(text);
    if (raw)
        return new RegExp(`</${raw[1]}>`, 'i');
    if (/^ {0,3}<!--/.test(text))
        return /-->/;
    if (/^ {0,3}<\?/.test(text))
        return /\?>/;
    if (/^ {0,3}<!\[CDATA\[/.test(text))
        return /\]\]>/;
    if (/^ {0,3}<![A-Z]/.test(text))
        return />/;
    if (/^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[\t />]|$)/i.test(text))
        return null;
    // A standalone complete custom/inline tag starts a raw block only outside
    // an existing paragraph (Markdown HTML block type 7).
    if (!inParagraph && /^ {0,3}(?:<\/[A-Za-z][A-Za-z0-9-]*\s*>|<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>)\s*$/.test(text))
        return null;
    return undefined;
};
const expandMarkdownTabs = (text) => {
    let column = 0;
    return text.replace(/\t|[^\t]+/g, value => {
        const expanded = value === '\t' ? ' '.repeat(4 - column % 4) : value;
        column += expanded.length;
        return expanded;
    });
};
// Tokenize whole HTML tags and comments before looking for literal elements.
// A code-looking string in another tag's quoted attribute or a comment is text,
// rather than an element which can claim a following canvas or Markdown span.
export const readMarkdownHtmlToken = (content, start, openingLimit = content.length) => {
    const tags = /<!--[\s\S]*?(?:-->|$)|<\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/y;
    let tag = null;
    for (let offset = content.indexOf('<', start); offset !== -1 && offset < openingLimit; offset = content.indexOf('<', offset + 1)) {
        tags.lastIndex = offset;
        tag = tags.exec(content);
        if (tag)
            break;
    }
    if (!tag)
        return null;
    const body = tags.lastIndex;
    let end = body;
    const closing = tag[0][1] === '/';
    // Raw-text elements cannot contain HTML child elements either.
    if (!closing && /^(script|style|textarea)$/i.test(tag[1] ?? '')) {
        const close = new RegExp(`</${tag[1]}\\s*>`, 'gi');
        close.lastIndex = body;
        end = close.exec(content) ? close.lastIndex : content.length;
    }
    return { start: tag.index, body, end, name: tag[1], closing };
};
/** Reuse nested matches within one parse, including unsuccessful matches.
 * Start at a confirmed opening: earlier Markdown literals may contain HTML
 * strings which must not affect how this element's contents are tokenized.
 */
export const createMarkdownHtmlCodeReader = (content) => {
    const ends = new Map();
    return (opening) => {
        const cached = ends.get(opening.start);
        if (cached !== undefined)
            return cached;
        const name = opening.name?.toLowerCase();
        const stack = [opening.start];
        let scanned = opening.body;
        for (let tag = readMarkdownHtmlToken(content, scanned); tag; tag = readMarkdownHtmlToken(content, scanned)) {
            scanned = tag.end;
            if (tag.name?.toLowerCase() !== name)
                continue;
            if (!tag.closing)
                stack.push(tag.start);
            else {
                ends.set(stack.pop(), tag.body);
                if (!stack.length)
                    return tag.body;
            }
        }
        for (const start of stack)
            ends.set(start, null);
        return null;
    };
};
export const readMarkdownHtmlCodeEnd = (content, opening) => (createMarkdownHtmlCodeReader(content)(opening));
/** Preserve offsets while masking nested blocks and raw HTML. Top-level fences
 * remain available to callers which explicitly own a fenced control protocol.
 */
function maskMarkdownBlockOwners(content, matchTopLevelFence, preserveRootHtml = false, syntax = content, boundaries, ownership) {
    let owner = null;
    const parents = [];
    let paragraph = false;
    let definitionEnd = 0;
    let definitionStart = 0;
    let html = null;
    let activeFence = null;
    let result = '';
    const mask = (text) => text.replace(/[^\r\n]/g, ' ');
    const track = (line, code, blockOwner, continuation = false) => {
        if (!ownership)
            return;
        const paragraphStart = continuation ? ownership.at(-1)?.paragraphStart ?? line.index : line.index;
        ownership.push({ start: line.index, end: line.index + line[0].length, paragraphStart, code,
            ...(line.index < definitionEnd && { definitionStart }),
            ...(html && { htmlStart: html.start }), containers: blockOwner?.containers ?? [] });
    };
    const readOwnedContent = (value, blockOwner) => {
        for (const container of blockOwner?.containers ?? []) {
            const line = readContainerLine(value, container.quote.length);
            if (leavesContainer(container, line.quoteDepth, line.body))
                return null;
            value = line.body.slice(container.indent);
        }
        return value;
    };
    for (const sourceLine of syntax.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
        if (!sourceLine[0])
            continue;
        const line = { index: sourceLine.index, 0: content.slice(sourceLine.index, sourceLine.index + sourceLine[0].length) };
        if (line.index < definitionEnd) {
            track(line, null, owner);
            result += mask(line[0]);
            continue;
        }
        // Parse indentation in Markdown columns, but emit original lines or
        // equal-length masks so consumers retain the original source offsets.
        const value = expandMarkdownTabs(sourceLine[0].replace(/\r\n?$|\n$/, ''));
        const originalValue = sourceLine[0] === line[0] ? value : expandMarkdownTabs(line[0].replace(/\r\n?$|\n$/, ''));
        if (!value.trim())
            boundaries?.push(line.index, line.index + line[0].length);
        if (activeFence) {
            const body = readOwnedContent(value, activeFence.owner);
            if (body !== null) {
                track(line, 'fence', activeFence.owner);
                result += activeFence.nested ? mask(line[0]) : line[0];
                const closing = activeFence.owner ? matchMarkdownFence(body) : matchTopLevelFence(body, activeFence.marker);
                if (closing && closesMarkdownFence(activeFence.marker, closing)) {
                    if (ownership)
                        ownership[ownership.length - 1].closesFence = true;
                    activeFence = null;
                }
                continue;
            }
            activeFence = null;
        }
        const previousOwner = owner;
        if (owner?.empty && !value.trim())
            owner = parents.pop() ?? null;
        if (owner && readOwnedContent(value, owner) === null) {
            // Leaving a child does not leave a parent list which still owns the line.
            for (let parent = parents.length - 1; parent >= 0; parent -= 1) {
                if (readOwnedContent(value, parents[parent]) === null)
                    continue;
                owner = parents[parent];
                parents.length = parent;
                break;
            }
        }
        if (html) {
            // Raw HTML only reads its opening containers; additional quote/list
            // looking prefixes in its body remain literal HTML content.
            const body = readOwnedContent(value, html.owner);
            if (body === null)
                html = null;
            else {
                track(line, null, html.owner);
                const originalBody = readOwnedContent(originalValue, html.owner) ?? originalValue;
                const ends = html.end ? html.end.test(originalBody) : !body.trim();
                result += preserveRootHtml && !html.owner ? line[0] : mask(line[0]);
                if (ends)
                    html = null;
                paragraph = false;
                continue;
            }
        }
        const continuation = owner ? readOwnedContent(value, owner) : null;
        const inParagraph = paragraph && owner === previousOwner && (!owner || continuation !== null);
        if (!owner && !inParagraph) {
            const end = readMarkdownReferenceDefinition(content, line.index);
            if (end !== null) {
                definitionStart = line.index;
                definitionEnd = end;
                track(line, null, owner);
                boundaries?.push(line.index, end);
                result += mask(line[0]);
                continue;
            }
        }
        let block = continuation ?? value;
        const opened = [];
        // Read each block from its parent's content, including deep list/quote
        // markers which are indented more than three columns in the original line.
        while (true) {
            // Thematic breaks outrank list markers. A setext underline belongs to
            // the preceding paragraph only in that same container's content.
            if (BLOCK_LINE.test(block) || inParagraph && !opened.length && /^ {0,3}(?:=+|-+)\s*$/.test(block))
                break;
            const current = readContainerLine(block, 1);
            if (current.quoteDepth) {
                opened.push({ quote: current.quoteDepth, indent: 0 });
                block = current.body;
            }
            else if (current.list) {
                const markerLength = /^ {0,3}(?:[-+*]|\d{1,9}[.)])/.exec(current.body)[0].length;
                const padding = current.list[0].length - markerLength;
                const empty = !current.body.slice(current.list[0].length).trim();
                const ordered = /^ {0,3}(\d{1,9})[.)]/.exec(current.body);
                // Only nonempty bullets and ordered lists starting at 1 may interrupt
                // an existing paragraph. A sibling outside that item starts afresh.
                if (inParagraph && !opened.length && (empty || ordered && Number(ordered[1]) !== 1))
                    break;
                // Empty items and padding wider than four columns own one padding
                // column; any remaining indentation belongs to the item's content.
                const indent = markerLength + (!empty && padding >= 1 && padding <= 4 ? padding : 1);
                opened.push({ quote: '', indent });
                block = current.body.slice(indent);
            }
            else
                break;
        }
        const blockParagraph = inParagraph && !opened.length;
        const setext = blockParagraph && /^ {0,3}(?:=+|-+)\s*$/.test(block);
        // Indentation cannot interrupt an existing container paragraph, even when
        // a lazy continuation omits its quote/list prefix.
        const lazyParagraph = Boolean(owner && paragraph && continuation === null && !opened.length);
        const marker = matchMarkdownFence(block)
            ?? (!opened.length && continuation === null && !lazyParagraph ? matchTopLevelFence(block, null) : null);
        const indentedCode = !blockParagraph && !lazyParagraph && /^ {4}/.test(block);
        const htmlEnd = markdownHtmlBlockEnd(block, blockParagraph || lazyParagraph);
        const interrupt = Boolean(opened.length || marker || BLOCK_LINE.test(block) || setext || indentedCode || htmlEnd !== undefined);
        if (interrupt) {
            boundaries?.push(line.index + (marker?.openingOffset ?? 0));
            if (BLOCK_LINE.test(block) || setext || indentedCode)
                boundaries?.push(line.index + line[0].length);
        }
        const lazy = owner && paragraph && value.trim() && !interrupt;
        const nested = Boolean(opened.length || continuation !== null || lazy || indentedCode);
        if (opened.length) {
            if (continuation === null) {
                owner = null;
                parents.length = 0;
            }
            for (const container of opened) {
                if (owner) {
                    owner.empty = false;
                    parents.push(owner);
                }
                owner = { containers: [...(owner?.containers ?? []), container], empty: !block.trim() };
            }
        }
        else if (continuation === null && !lazy) {
            owner = null;
            parents.length = 0;
        }
        else if (owner && value.trim())
            owner.empty = false;
        if (htmlEnd !== undefined) {
            html = { owner, end: htmlEnd, start: line.index };
            track(line, null, owner);
            if (htmlEnd?.test(readOwnedContent(originalValue, owner) ?? originalValue))
                html = null;
            result += preserveRootHtml && !nested ? line[0] : mask(line[0]);
            paragraph = false;
            continue;
        }
        if (marker) {
            activeFence = { marker, owner, nested };
            paragraph = false;
        }
        else {
            paragraph = Boolean(block.trim() && !BLOCK_LINE.test(block) && !setext && !indentedCode);
        }
        track(line, marker ? 'fence' : indentedCode ? 'indent' : null, owner, paragraph && (blockParagraph || lazyParagraph));
        result += nested ? mask(line[0]) : line[0];
    }
    return result;
}
/** Query code spans and container endings from the existing block parser.
 * Container identities survive child blocks but change at sibling boundaries.
 * Ranges include line endings, while root prose is bounded by the full source.
 */
export const createMarkdownBlockOwnerReader = (content, matchTopLevelFence = matchMarkdownFence) => {
    const lines = [];
    maskMarkdownBlockOwners(content, matchTopLevelFence, true, content, undefined, lines);
    const limits = new Map();
    const spans = [];
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        for (const container of line.containers)
            limits.set(container, line.end);
        const previous = lines[index - 1];
        if (line.code && previous?.code === line.code && previous.end === line.start
            && previous.containers.at(-1) === line.containers.at(-1)) {
            spans.push(spans[index - 1]);
            spans[index].end = line.end;
        }
        else
            spans.push({ start: line.start, end: line.end });
    }
    return (offset, includeNesting = false) => {
        let low = 0;
        let high = lines.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (lines[middle].start <= offset)
                low = middle + 1;
            else
                high = middle;
        }
        const index = Math.max(0, low - 1);
        const line = lines[index];
        const container = line?.containers.at(-1);
        return {
            ...(includeNesting ? { nested: Boolean(container), paragraphStart: line?.paragraphStart ?? 0,
                definitionStart: line?.definitionStart, htmlStart: line?.htmlStart, closesFence: !!line?.closesFence } : {}),
            code: line?.code ?? null,
            start: spans[index]?.start ?? 0,
            end: spans[index]?.end ?? content.length,
            limit: container ? limits.get(container) : content.length,
        };
    };
};
const maskMarkdownRanges = (content, ranges) => {
    let result = '';
    let copied = 0;
    for (const { start, end } of ranges) {
        if (start < copied)
            continue;
        result += content.slice(copied, start) + content.slice(start, end).replace(/[^\r\n]/g, 'x');
        copied = end;
    }
    return result + content.slice(copied);
};
export const markdownProseLinks = (content, matchTopLevelFence = matchMarkdownFence) => {
    if (!content.includes('['))
        return [];
    const boundaries = [0, content.length];
    const blocks = maskMarkdownBlockOwners(content, matchTopLevelFence, true, content, boundaries);
    const excluded = [
        ...readMarkdownInlineCode(blocks), ...readMaskedMarkdownBlockFences(blocks, matchTopLevelFence),
    ];
    for (const match of content.matchAll(/[^\r\n]+/g)) {
        if (match[0].trim() && !blocks.slice(match.index, match.index + match[0].length).trim()) {
            excluded.push({ start: match.index, end: match.index + match[0].length });
        }
    }
    excluded.sort((left, right) => left.start - right.start);
    // Custom fences may also contain spans found by the ordinary inline reader.
    // Unite their ownership before clipping so inner ranges cannot end before a segment.
    const merged = [];
    for (const range of excluded) {
        const previous = merged.at(-1);
        if (previous && range.start <= previous.end)
            previous.end = Math.max(previous.end, range.end);
        else
            merged.push({ ...range });
    }
    const starts = [...new Set(boundaries)].sort((left, right) => left - right);
    const links = [];
    let ownerIndex = 0;
    // Markdown resolves block boundaries before inline links. Reuse those
    // existing boundaries, just as the source-footer reader scans prose groups.
    for (let index = 0; index < starts.length - 1; index += 1) {
        const start = starts[index];
        const end = starts[index + 1];
        while (merged[ownerIndex]?.end <= start)
            ownerIndex += 1;
        const owners = [];
        for (let owner = ownerIndex; merged[owner]?.start < end; owner += 1) {
            owners.push({ start: Math.max(0, merged[owner].start - start), end: Math.min(end, merged[owner].end) - start });
        }
        for (const link of readMarkdownLinks(content.slice(start, end), owners))
            links.push({ start: start + link.start, end: start + link.end });
    }
    // Labels can contain another link or image, so the link reader completes
    // inner ranges first. Consumers mask in source order and must see the outer
    // owner before its children, including its destination and optional title.
    return links.sort((left, right) => left.start - right.start || right.end - left.end);
};
export function maskMarkdownNestedBlocks(content, matchTopLevelFence = matchMarkdownFence) {
    const links = markdownProseLinks(content, matchTopLevelFence);
    const result = maskMarkdownBlockOwners(content, matchTopLevelFence, false, maskMarkdownRanges(content, links));
    // Inline HTML code is literal too. Resolve it before a second fence scan so
    // fence-looking lines inside the HTML cannot consume a following real control.
    if (!/<(?:pre|code)(?=[\s/>])/i.test(result))
        return result;
    const fences = [...readMaskedMarkdownBlockFences(result, matchTopLevelFence)];
    const prose = maskMarkdownRanges(maskMarkdownInlineCode(result), links);
    let copied = 0;
    let masked = '';
    let htmlScan = 0;
    let fenceIndex = 0;
    const readHtmlCodeEnd = createMarkdownHtmlCodeReader(content);
    for (let opening = readMarkdownHtmlToken(prose, htmlScan); opening; opening = readMarkdownHtmlToken(prose, htmlScan)) {
        const { start } = opening;
        while (fences[fenceIndex]?.end <= start)
            fenceIndex += 1;
        const fence = fences[fenceIndex];
        if (fence && fence.start <= start) {
            htmlScan = fence.end;
            continue;
        }
        if (isMarkdownEscaped(content, start)) {
            htmlScan = start + 1;
            continue;
        }
        htmlScan = opening.end;
        if (opening.closing || !/^(pre|code)$/i.test(opening.name ?? ''))
            continue;
        const end = readHtmlCodeEnd(opening);
        if (end === null)
            continue;
        masked += result.slice(copied, start) + result.slice(start, end).replace(/[^\r\n]/g, ' ');
        copied = end;
        htmlScan = end;
    }
    return masked + result.slice(copied);
}
/** Resolve inline owners in source order. HTML is opaque only after an earlier
 * Markdown code span has had the opportunity to claim its opening token.
 */
function* readMarkdownInlineLiterals(content, matchTopLevelFence, htmlMode, runIndex, links = []) {
    if (!content.includes('`'))
        return;
    if (htmlMode !== 'preserve' && !/[\r\n]/.test(content)) {
        const runs = Array.from(content.matchAll(/`+/g), run => ({ start: run.index, length: run[0].length }));
        if (runIndex)
            runIndex.accept(runs, content.length);
        else
            yield* matchBacktickRuns(content, runs);
        return;
    }
    let runs = [];
    let quote = '';
    let fence = null;
    let html = null;
    let atBlockStart = true;
    let definitionEnd = 0;
    let proseStart = 0;
    let indexedFrom = -1;
    let indexedUntil = 0;
    let indexedRuns = [];
    let runCursor = 0;
    let consumed = 0;
    let htmlLiteralEnd = 0;
    let htmlTokenEnd = 0;
    let linkCursor = 0;
    const readHtmlCodeEnd = createMarkdownHtmlCodeReader(content);
    const flush = function* (end) {
        const blockRuns = runs;
        runs = [];
        if (runIndex)
            runIndex.accept(blockRuns, end);
        else
            yield* matchBacktickRuns(content, blockRuns);
        return Boolean(runIndex && end > runIndex.through);
    };
    const inlineCodeAt = (offset) => {
        if (proseStart < indexedFrom || offset >= indexedUntil) {
            indexedFrom = proseStart;
            indexedUntil = content.length;
            indexedRuns = [];
            runCursor = consumed = 0;
            // Index only through this prose block. Keep its raw runs reusable after
            // an HTML owner: runs inside that owner are skipped without reparsing the
            // rest of the block, including when no complete span can be formed.
            Array.from(readMarkdownInlineLiterals(content.slice(proseStart), matchMarkdownFence, undefined, {
                through: offset - proseStart,
                accept: (blockRuns, end) => {
                    const absolute = blockRuns.map(run => ({ ...run, start: proseStart + run.start }));
                    const closingRuns = indexBacktickClosings(content, absolute);
                    for (const run of absolute)
                        indexedRuns.push({ ...run, close: closingRuns.get(run.start) });
                    indexedUntil = proseStart + end;
                },
            }));
        }
        for (; runCursor < indexedRuns.length; runCursor += 1) {
            const run = indexedRuns[runCursor];
            if (run.start < Math.max(proseStart, consumed))
                continue;
            if (run.start >= offset)
                return undefined;
            if (run.close === undefined)
                continue;
            const escaped = Number(isMarkdownEscaped(content, run.start));
            const start = run.start + escaped;
            const end = run.close + run.length - escaped;
            if (start < offset && offset < end)
                return { start, end };
            consumed = end;
        }
        return undefined;
    };
    lines: for (const line of content.matchAll(/[^\r\n]+|\r\n?|\n/g)) {
        if (line.index + line[0].length <= htmlLiteralEnd)
            continue;
        // Consecutive line endings enclose a paragraph boundary even if no text is matched.
        if (/^[\r\n]/.test(line[0])) {
            if (/^[\r\n]/.test(content[line.index + line[0].length] ?? '')) {
                if (yield* flush(line.index + line[0].length))
                    return;
                proseStart = line.index + line[0].length;
                atBlockStart = true;
            }
            continue;
        }
        if (line.index < definitionEnd)
            continue;
        let rawStart = Math.max(line.index, htmlLiteralEnd);
        let raw = content.slice(rawStart, line.index + line[0].length);
        // Inline HTML code owns its contents just as fenced examples do. Resolve
        // that ownership before a custom opening or its apparent closing marker.
        if (!fence && !html && (htmlMode === 'preserve' || matchTopLevelFence !== matchMarkdownFence)
            && !matchMarkdownFence(readContainerLine(raw).text)) {
            let htmlScan = Math.max(rawStart, htmlTokenEnd);
            for (;;) {
                while (links[linkCursor] && links[linkCursor].start < htmlScan)
                    linkCursor += 1;
                const link = links[linkCursor]?.start < line.index + line[0].length ? links[linkCursor] : undefined;
                const html = readMarkdownHtmlToken(content, htmlScan, link?.start ?? line.index + line[0].length);
                const opening = html ?? link;
                if (!opening)
                    break;
                const { start } = opening;
                const prefix = raw.slice(0, start - rawStart);
                // With no preceding backtick run, HTML cannot be inside an inline
                // span. Avoid rescanning the entire remaining answer for every tag.
                const inline = (runs.length || prefix.includes('`')) ? inlineCodeAt(start) : undefined;
                if (inline) {
                    htmlScan = inline.end;
                    continue;
                }
                if (isMarkdownEscaped(content, start)) {
                    htmlScan = start + 1;
                    continue;
                }
                const token = html ?? undefined;
                const codeEnd = token && !token.closing && /^(pre|code)$/i.test(token.name ?? '')
                    ? readHtmlCodeEnd(token) : null;
                const end = codeEnd ?? opening.end;
                for (const run of prefix.matchAll(/`+/g))
                    runs.push({ start: rawStart + run.index, length: run[0].length });
                if (yield* flush(start))
                    return;
                if (htmlMode === 'include')
                    yield { start, body: token?.body ?? start, close: end, end, html: token, opaque: !token || codeEnd !== null };
                htmlLiteralEnd = end;
                htmlScan = htmlTokenEnd = htmlLiteralEnd;
                proseStart = htmlLiteralEnd;
                if (htmlLiteralEnd >= line.index + line[0].length)
                    continue lines;
                rawStart = htmlLiteralEnd;
                raw = content.slice(rawStart, line.index + line[0].length);
            }
        }
        const { quotePrefix, quoteDepth, body, list, text } = readContainerLine(raw);
        if (fence && leavesContainer(fence, quoteDepth, body))
            fence = null;
        if (html && leavesContainer(html, quoteDepth, body))
            html = null;
        let marker = matchMarkdownFence(fence ? body.slice(fence.indent) : text);
        if (!marker && !fence && !html && !quoteDepth && !list && matchTopLevelFence !== matchMarkdownFence) {
            const candidate = matchTopLevelFence(raw, null);
            if (candidate?.openingOffset !== undefined) {
                const opening = rawStart + candidate.openingOffset;
                const prefix = raw.slice(0, candidate.openingOffset);
                // A complete code span owns a joined marker only when its opening
                // precedes that marker. The marker cannot pair with its own HTML body.
                const literal = (runs.length || prefix.includes('`')) && inlineCodeAt(opening);
                if (!literal) {
                    for (const run of prefix.matchAll(/`+/g))
                        runs.push({ start: rawStart + run.index, length: run[0].length });
                    marker = candidate;
                }
            }
        }
        if (fence || (marker && !html)) {
            if (yield* flush(rawStart))
                return;
            proseStart = rawStart + raw.length;
            indexedUntil = 0;
            atBlockStart = true;
            if (!fence && marker)
                fence = { ...marker, quote: quoteDepth, indent: list?.[0].length ?? 0 };
            else if (fence && marker && closesMarkdownFence(fence, marker))
                fence = null;
            continue;
        }
        const htmlOpening = /^ {0,3}(<!--|<(pre|script|style|textarea)(?=[ \t/>]|$))/i.exec(text);
        if (html || htmlOpening) {
            if (yield* flush(rawStart))
                return;
            // A raw HTML line may also contain prose after its actual closing tag.
            // The custom reader resolves that owner before indexing the remaining
            // prose; the default reader must not cache its skipped tail as indexed.
            if (runIndex)
                return;
            proseStart = rawStart + raw.length;
            indexedUntil = 0;
            atBlockStart = true;
            html ??= { quote: quoteDepth, indent: list?.[0].length ?? 0,
                close: htmlOpening?.[2] ? new RegExp(`</${htmlOpening[2]}>`, 'i') : /-->/ };
            if (html.close.test(text))
                html = null;
            continue;
        }
        const standalone = BLOCK_LINE.test(body) || (list !== null && BLOCK_LINE.test(text));
        const startsContainer = Boolean(list || (quoteDepth && quoteDepth !== quote));
        if (!text.trim() || standalone || startsContainer) {
            if (yield* flush(rawStart))
                return;
            proseStart = rawStart;
        }
        quote = quoteDepth || quote;
        if (atBlockStart || startsContainer) {
            const start = rawStart + quotePrefix.length + (list?.[0].length ?? 0);
            definitionEnd = readMarkdownReferenceDefinition(content, start) ?? 0;
            if (definitionEnd) {
                atBlockStart = true;
                continue;
            }
        }
        atBlockStart = standalone || !text.trim();
        for (const run of raw.matchAll(/`+/g))
            runs.push({ start: rawStart + run.index, length: run[0].length });
        if (standalone) {
            if (yield* flush(rawStart + raw.length))
                return;
            proseStart = rawStart + raw.length;
        }
    }
    yield* flush(content.length);
}
/** Match complete inline code spans within their Markdown prose blocks. */
export function* readMarkdownInlineCode(content, matchTopLevelFence = matchMarkdownFence) {
    yield* readMarkdownInlineLiterals(content, matchTopLevelFence);
}
/** Equal-length syntax for a custom fenced protocol: both Markdown code and
 * actual inline HTML owners hide their tokens and contents from its markers.
 */
export const maskMarkdownProseLiterals = (content, matchTopLevelFence) => {
    const links = markdownProseLinks(content, matchTopLevelFence);
    const source = maskMarkdownBlockOwners(content, matchTopLevelFence, true, maskMarkdownRanges(content, links));
    let result = '';
    let copied = 0;
    for (const { start, end, html, opaque } of readMarkdownInlineLiterals(source, matchTopLevelFence, 'include', undefined, links)) {
        const literal = source.slice(start, end);
        // Keep actual HTML block delimiters, while preventing attributes and raw
        // contents on later lines from inventing additional Markdown block owners.
        // Complete pre/code elements are already opaque as a whole.
        // Code spans stay nonempty so they cannot end a surrounding HTML block.
        let syntax = literal.replace(/[^\r\n]/g, opaque || !html ? 'x' : ' ');
        if (html && !opaque) {
            const headLength = html.name ? html.name.length + (html.closing ? 3 : 2) : 4;
            syntax = literal.slice(0, headLength) + syntax.slice(headLength);
            if (html.name) {
                const openingEnd = html.body - start;
                syntax = syntax.slice(0, openingEnd - 1) + '>' + syntax.slice(openingEnd);
                if (html.end > html.body) {
                    const closing = new RegExp(`</${html.name}\\s*>$`, 'i').exec(literal);
                    if (closing)
                        syntax = syntax.slice(0, closing.index) + closing[0];
                }
            }
            else if (literal.endsWith('-->'))
                syntax = syntax.slice(0, -3) + '-->';
        }
        result += source.slice(copied, start) + syntax;
        copied = end;
    }
    return result + source.slice(copied);
};
export const mapMarkdownInlineProse = (content, transform) => {
    let result = '';
    let copied = 0;
    for (const { start, end } of readMarkdownInlineCode(content)) {
        result += transform(content.slice(copied, start)) + content.slice(start, end);
        copied = end;
    }
    return result + transform(content.slice(copied));
};
/** 'preserve' leaves HTML available to the caller while ignoring backticks
 * owned by its attributes or code elements when matching Markdown spans. */
export const maskMarkdownInlineCode = (content, mask = ' ', matchTopLevelFence = matchMarkdownFence, htmlMode) => {
    if (!content.includes('`'))
        return content;
    let result = '';
    let copied = 0;
    for (const { start, end } of readMarkdownInlineLiterals(content, matchTopLevelFence, htmlMode)) {
        result += content.slice(copied, start) + content.slice(start, end).replace(/[^\r\n]+/g, line => mask.repeat(line.length));
        copied = end;
    }
    return result + content.slice(copied);
};
