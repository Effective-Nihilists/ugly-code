import { expect, it } from 'vitest';
import {
  chooseDrawing,
  flowchartDirection,
  diagramImage,
} from '../../../client/harness/ui/markdownDiagram';

it('compares both dimensions and keeps the original when both fit', () => {
  const original = { src: 'wide', width: 1450, height: 70, horizontal: true };
  const alternate = { src: 'tall', width: 180, height: 800, horizontal: false };
  const variants = { original, alternate };
  expect(chooseDrawing(variants, 'auto', 350, 500)).toBe(alternate);
  expect(chooseDrawing(variants, 'auto', 700, 160)).toBe(original);
  expect(chooseDrawing(variants, 'auto', 1500, 1000)).toBe(original);
  expect(chooseDrawing(variants, 'horizontal', 350, 500)).toBe(original);
  expect(chooseDrawing(variants, 'vertical', 1500, 1000)).toBe(alternate);
  expect(chooseDrawing(variants, 'original', 350, 500)).toBe(original);
});
it('changes the outer declaration only and preserves reverse direction', () => {
  const body = '\nsubgraph nested\n direction LR\n A[graph LR] --> B\nend';
  expect(flowchartDirection('%% test\ngraph RL' + body)?.source).toBe(
    '%% test\ngraph BT' + body,
  );
  expect(flowchartDirection('flowchart TB' + body)?.source).toBe(
    'flowchart LR' + body,
  );
  expect(
    flowchartDirection('sequenceDiagram\nA->>B: graph LR'),
  ).toBeUndefined();
});
it('gives Mermaid SVG intrinsic dimensions and leaves authored colors intact', async () => {
  const drawings = await diagramImage(
    'Mermaid',
    'flowchart LR\nA-->B\nstyle A fill:#287a45,color:#fff',
    new AbortController().signal,
    'light',
  );
  for (const d of [drawings.original, drawings.alternate]) {
    const source = decodeURIComponent(d!.src);
    expect(source).toContain(
      'width="' + String(d!.width) + '" height="' + String(d!.height) + '"',
    );
    expect(source).toContain('#287a45');
    expect(source).toContain('#f4e3e2');
  }
});
