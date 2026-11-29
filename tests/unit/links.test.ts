import { describe, expect, it } from 'vitest';
import { GET } from '../../src/pages/api/search-index';
import { factById, images, mcqs, topicBySlug } from '../../src/lib/data';
import { fileKey } from '../../src/lib/page-key';
import { isPlayable } from '../../src/lib/quiz';
import { fileFromSlug, mcqHref, unitsByFile } from '../../src/lib/sources';

type Doc = { id: string; type: 'topic' | 'fact' | 'mcq' | 'image'; href: string };
const index = async () => (await (GET as unknown as () => Response)().json()) as Doc[];

describe('search links', () => {
  it('open exactly the item they name', async () => {
    const docs = await index();
    expect(docs.length).toBeGreaterThan(factById.size);
    for (const d of docs) {
      if (d.type === 'topic') {
        const t = topicBySlug.get(d.id.replace(/^topic:/, ''))!;
        expect(d.href).toBe(`/study/${t.system}/${t.slug}`);
      } else if (d.type === 'fact') {
        expect(factById.has(d.id)).toBe(true);
        expect(d.href).toBe(`/facts/${d.id}`);
      } else if (d.type === 'mcq') expect(d.href).toBe(mcqHref(mcqs.find((m) => m.qid === d.id)!));
      else expect(images.some((i) => d.href === `/atlas?img=${encodeURIComponent(i.file)}`)).toBe(true);
    }
  });

  it('list the questions that can be practised, with options or as recall', async () => {
    const found = (await index()).filter((d) => d.type === 'mcq').map((d) => d.id);
    expect(found.sort()).toEqual(
      mcqs
        .filter((m) => isPlayable(m) || m.keyEvidence)
        .map((m) => m.qid)
        .sort(),
    );
  });
});

describe('question links', () => {
  it('open the player, or the paper page of a question the player cannot show', () => {
    expect(mcqs.some((m) => !isPlayable(m))).toBe(true);
    for (const m of mcqs) {
      const href = mcqHref(m);
      if (isPlayable(m)) {
        expect(href).toBe(`/practice/mcq?q=${m.qid}`);
        continue;
      }
      if (m.keyEvidence) {
        expect(href).toBe(`/practice/recall?q=${m.qid}`);
        continue;
      }
      const [, section, slug, unit] = href.split('/');
      expect(section, href).toBe('sources');
      const file = fileFromSlug(slug)!;
      expect(fileKey(file), m.qid).toBe(fileKey(m.file));
      expect(
        unitsByFile.get(file)!.some((p) => p.page === Number(unit)),
        href,
      ).toBe(true);
    }
  });
});
