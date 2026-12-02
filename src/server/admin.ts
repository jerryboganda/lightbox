// Admin console, split by concern under src/server/admin/: base (guards, overview), users, announcements, moderation
// (item context, reports, comments, polls), ai (generated-MCQ review, AI quality), radar, usage, audit and exports.
// Every mutation audits. Import from here: this file keeps the public names.

export { isAdmin, denied, overview, navCounts } from './admin/base';
export type { Result } from './admin/base';
export { listUsers, addUser, BULK_MAX, parseBulk, bulkAdd, resetMany, userAction } from './admin/users';
export type { UserRow } from './admin/users';
export {
  announcementCount,
  listAnnouncements,
  activeAnnouncements,
  announce,
  restoreAnnouncement,
  hideAnnouncement,
} from './admin/announcements';
export {
  context,
  REPORT_STATUS,
  REPORT_KINDS,
  REPORT_TYPES,
  listReports,
  reportCounts,
  resolveReport,
  COMMENT_FILTERS,
  listComments,
  commentCounts,
  hideComment,
  unhideComment,
  deleteComment,
  listPolls,
  POLL_KEYS,
  createPoll,
  setPollClosed,
  deletePoll,
} from './admin/moderation';
export type { Ctx, ReportRow, CommentRow, PollRow } from './admin/moderation';
export {
  AI_STATUS,
  listAiMcqs,
  aiCounts,
  checkMcq,
  editAiMcq,
  reviewAiMcq,
  reviewAiMcqs,
  bulkTopics,
  AI_KIND_LABELS,
  aiQuality,
} from './admin/ai';
export type { AiFact, AiRow, BulkTopic } from './admin/ai';
export { classRadar, nudgeStudent } from './admin/radar';
export type { RadarFlag } from './admin/radar';
export { aiUsage } from './admin/usage';
export { AUDIT_PAGE, ACTION_LABELS, AREA_LABELS, actionLabel, auditPage, recentAudit } from './admin/audit';
export { reportsExport, commentsExport, csvCell, usersCsv, exportFile } from './admin/exports';
