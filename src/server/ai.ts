// AI gateway (OpenCode Go, OpenAI-compatible), split by concern under src/server/ai/: core (quotas, queue, model calls,
// telemetry, HTTP streaming), grounding (retrieval, citations, rules), explain (fact explanations, dispute summaries,
// mistakes), tutor (chats), aids (topic aids, TOACS coach), feedback (votes, shared answers) and mcqs (generated
// questions). Import from here: this file keeps the public names.

export {
  AiError,
  AI,
  MSG,
  aiEnabled,
  quota,
  assertReady,
  toAiError,
  sseData,
  markEvent,
  callModel,
  aiFail,
  follow,
  sse,
} from './ai/core';
export type { Kind, Msg, Quota, Cite, AiCode, Status, Chunk, CallOpts, CallResult } from './ai/core';
export { retrieve, retrieveRelevant, topicFacts, factLine, citeIds, citeInfo, judge, RULES } from './ai/grounding';
export { explainFact, cachedHook, disputeRecord, summariseDispute, mcqPageFacts, explainMistake } from './ai/explain';
export {
  CHAT,
  listChats,
  getChat,
  chatTopic,
  createChat,
  renameChat,
  deleteChat,
  chatMessages,
  tutorReply,
  saveAnswerToNotes,
} from './ai/tutor';
export type { Chat, ChatMessage } from './ai/tutor';
export { AIDS, isAidKind, cachedAid, topicAid, COACH_TEXT, coachGrade, coachAnswer } from './ai/aids';
export type { AidKind, CoachGrade } from './ai/aids';
export { FEEDBACK_KINDS, DOWN_REASONS, isShared, prewarmOne, setFeedback, myVote } from './ai/feedback';
export type { FeedbackKind, SharedKind } from './ai/feedback';
export {
  validateMcq,
  parseMcqs,
  MAX_PENDING,
  MAX_PENDING_ADMIN,
  isNearDuplicate,
  generateMcqs,
  approvedMcqs,
  pendingCount,
  approvedCount,
} from './ai/mcqs';
export type { GenMcq, BankMcq } from './ai/mcqs';
