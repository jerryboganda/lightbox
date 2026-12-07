import { pageTextNamer } from '../../scripts/page-text-name.mjs';
import coverage from '../data/coverage.json';

// Past-paper questions may use the legacy normalized filename or the pipeline's current page-text filename.
const stemKey = (file: string) =>
  file
    .replace(/__u\d+\.txt$/i, '')
    .replace(/\.(pdf|docx?|pptx?|jpe?g|png|txt)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const files = coverage.filter((row) => !row.duplicateOf).map((row) => row.name);
const pageTextName = pageTextNamer(coverage.map((row) => row.name));
const counts = new Map<string, number>();
for (const file of files) {
  const stem = stemKey(file);
  counts.set(stem, (counts.get(stem) ?? 0) + 1);
}

const keyByFile = new Map<string, string>();
const keyByPageStem = new Map<string, string>();
for (const file of files) {
  const stem = stemKey(file);
  const key = counts.get(stem) === 1 ? stem : file;
  keyByFile.set(file, key);
  keyByPageStem.set(
    pageTextName(file, 1)
      .replace(/__u\d+\.txt$/i, '')
      .toLowerCase(),
    key,
  );
}

export const fileKey = (file: string) =>
  keyByFile.get(file) ?? keyByPageStem.get(file.replace(/__u\d+\.txt$/i, '').toLowerCase()) ?? stemKey(file);

export const pageKey = (file: string, unit: number) => `${fileKey(file)}|${unit}`;
