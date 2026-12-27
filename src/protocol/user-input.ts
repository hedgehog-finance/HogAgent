/** An explicit main-model request, never inferred from ordinary questions. */
export function userInputQuestion(text: string): string | undefined {
  let fence: string | undefined;
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    const marker = /^(?:`{3,}|~{3,})/.exec(line)?.[0];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && line === marker) fence = undefined;
      continue;
    }
    if (!fence && line === '[ASK_USER]') return lines.slice(index + 1).join('\n').trim() || undefined;
  }
  return undefined;
}
