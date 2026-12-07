import { describe, expect, it } from 'vitest';
import { CONTENT_REV, facts, mcqById, mcqs, stats } from '../../src/lib/data';
import { fileKey, pageKey } from '../../src/lib/page-key';
import { pagePath, safePath } from '../../src/lib/safe-path';
import { ago, clip, host, initials, linkParts, plural, shortDate, text, urls } from '../../src/lib/text';
import {
  clockTime,
  DAY,
  dayKey,
  dayStart,
  daysUntil,
  fromDayKey,
  hourOfDay,
  minuteOfDay,
  weekStart,
} from '../../src/lib/time';

describe('Pakistan days', () => {
  const lateUtc = Date.UTC(2025, 5, 15, 20, 30); // 16 June, 01:30 in Pakistan

  it('starts each day at Pakistan midnight', () => {
    expect(dayKey(lateUtc)).toBe('2025-06-16');
    expect(dayStart(lateUtc)).toBe(Date.UTC(2025, 5, 15, 19));
    expect(fromDayKey('2025-06-16')).toBe(dayStart(lateUtc));
    expect(dayKey(dayStart(lateUtc) - 1)).toBe('2025-06-15');
    expect(minuteOfDay(lateUtc)).toBe(90);
    expect(hourOfDay(lateUtc)).toBe(1);
    expect(clockTime(lateUtc)).toBe('01:30');
  });

  it('starts weeks on Monday', () => {
    expect(dayKey(weekStart(lateUtc))).toBe('2025-06-16'); // that Monday
    expect(dayKey(weekStart(lateUtc - 2 * 3_600_000))).toBe('2025-06-09'); // still Sunday there
    expect(weekStart(weekStart(lateUtc) + 6 * DAY)).toBe(weekStart(lateUtc));
  });

  it('counts whole days to a date', () => {
    expect(daysUntil(null, lateUtc)).toBeNull();
    expect(daysUntil('2025-06-16', lateUtc)).toBe(0);
    expect(daysUntil('2025-06-17', lateUtc)).toBe(1);
    expect(daysUntil('2025-06-15', lateUtc)).toBe(-1);
  });
});

describe('page keys', () => {
  it('match a source file to the pipeline unit files made from it', () => {
    expect(pageKey('(FINAL) IMM Feb 2025-2.pdf', 3)).toBe(pageKey('FINAL_IMM_Feb_2025-2__u003.txt', 3));
    expect(fileKey('WhatsApp Image 2026-09-23 at 8.46.00 PM (1).jpeg')).toBe(
      fileKey('WhatsApp_Image_2026-09-23_at_8.46.00_PM_1__u001.txt'),
    );
    expect(pageKey('IMM toacs march 2026.pptx', 2)).not.toBe(pageKey('IMM toacs march 2026.pptx', 3));
  });

  it('keeps the November PDF and PowerPoint source pages distinct', () => {
    expect(pageKey('IMM TOACS NOV 2020.pdf', 27)).not.toBe(pageKey('IMM TOACS NOV 2020.pptx', 27));
    expect(pageKey('IMM_TOACS_NOV_2020__u027.txt', 27)).not.toBe(pageKey('IMM TOACS NOV 2020.pdf', 27));
  });

  it('find the same facts for every question as the pipeline naming does', () => {
    const stem = (file: string) =>
      file
        .replace(/\.[a-z0-9]+$/i, '')
        .replace(/[^A-Za-z0-9-]+/g, '_')
        .replace(/^_+|_+$/g, '');
    for (const m of mcqs) {
      const byName = facts.filter((f) => f.unit === m.unit && m.file.startsWith(`${stem(f.file)}__u`)).map((f) => f.id);
      const byKey = facts.filter((f) => pageKey(f.file, f.unit) === pageKey(m.file, m.unit)).map((f) => f.id);
      expect(byKey, m.qid).toEqual(byName);
    }
  });
});

describe('safe paths', () => {
  it('keeps same-site paths with their query and fragment', () => {
    for (const ok of ['/', '/study/chest/x', '/practice/mcq?q=FEB2025-Q13', '/library?tab=cards#card-1', '/..//x'])
      expect(safePath(ok), ok).toBe(ok);
  });

  it('refuses anything a browser could read as another site', () => {
    for (const bad of [
      '//evil.com',
      '/\\evil.com',
      '/\\/evil.com',
      '/\t/evil.com',
      '/\n/evil.com',
      '/ /x',
      'https://evil.com',
      'evil.com',
      '',
      '/a\\b',
      `/${'a'.repeat(400)}`,
      null,
      42,
    ])
      expect(safePath(bad), JSON.stringify(bad)).toBeNull();
  });

  it('page paths also drop queries, fragments and quotes', () => {
    expect(pagePath('/study/chest/x')).toBe('/study/chest/x');
    for (const bad of ['/x?y=1', '/x#y', '/x"y', "/x'y", '/x<y>', '//x']) expect(pagePath(bad), bad).toBeNull();
  });
});

describe('text helpers', () => {
  it('clips, counts and validates', () => {
    expect(clip('short', 10)).toBe('short');
    expect(clip('a long sentence', 7)).toBe('a long…');
    expect(plural(1, 'card')).toBe('1 card');
    expect(plural(0, 'card')).toBe('0 cards');
    expect(plural(2, 'MCQ', 'MCQs')).toBe('2 MCQs');
    expect(text('  hi  ', 5)).toBe('hi');
    expect(text('   ', 5)).toBeNull();
    expect(text('toolong', 5)).toBeNull();
    expect(text(5, 5)).toBeNull();
  });

  it('reads source links', () => {
    expect(urls('see https://a.org/x; and http://b.org/y).')).toEqual(['https://a.org/x', 'http://b.org/y']);
    expect(host('https://www.radiopaedia.org/articles/x')).toBe('radiopaedia.org');
    expect(host('not a url')).toBe('not a url');
    expect(linkParts('https://www.a.org/articles/lobar%20collapse/')).toEqual({
      host: 'a.org',
      page: 'lobar collapse',
    });
    expect(linkParts('https://a.org/%E0%A4%A')).toEqual({ host: 'a.org', page: '%E0%A4%A' });
    expect(linkParts('nonsense')).toEqual({ host: 'nonsense', page: '' });
  });
});

describe('content lookups', () => {
  it('index every question once and carry the content revision', () => {
    expect(mcqById.size).toBe(mcqs.length);
    expect(CONTENT_REV).toBe(stats.generatedAt);
  });
});

describe('people and time labels', () => {
  const now = Date.UTC(2025, 8, 20, 6);

  it('says how long ago, then gives the Pakistan date', () => {
    expect(ago(now - 20_000, now)).toBe('just now');
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(ago(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(ago(now - 2 * DAY, now)).toBe('2 d ago');
    expect(ago(Date.UTC(2025, 8, 1, 20), now)).toBe('2 Sep');
    expect(ago(Date.UTC(2024, 0, 3), now)).toBe('3 Jan 2024');
    expect(shortDate(now, true)).toBe('20 Sep 2025');
  });

  it('makes initials', () => {
    expect(initials('Ayesha  Amjad Khan')).toBe('AA');
    expect(initials('')).toBe('?');
  });
});
