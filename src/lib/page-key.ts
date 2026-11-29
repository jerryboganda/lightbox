// One key for a source page. Facts, pages and images name the source file ("(FINAL) IMM Feb 2025-2.pdf"); past-paper
// questions name the pipeline's unit file ("FINAL_IMM_Feb_2025-2__u003.txt"). Both reduce to the same key.
// The pipeline names questions after the file stem, so a stem shared by two formats (one PDF/PPTX pair in the corpus)
// cannot be told apart.
export const fileKey = (file: string) =>
  file
    .replace(/__u\d+\.txt$/i, '')
    .replace(/\.(pdf|docx?|pptx?|jpe?g|png|txt)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export const pageKey = (file: string, unit: number) => `${fileKey(file)}|${unit}`;
