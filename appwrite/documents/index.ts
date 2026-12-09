/**
 * The document write helper.
 *
 * Every write in this product goes through here. Nothing else calls createRow,
 * updateRow or deleteRow -- enforced by a lint rule and a guard test, because
 * Appwrite stamps access per row at write time and there is no policy to audit,
 * only every write path.
 *
 * Import from this module, not from the files inside it.
 */
export {
  circleTeamId,
  isCircleTeamId,
  athleteIdFromCircle,
  CIRCLE_ROLES,
} from "./circle";

export {
  addCoachToCircle,
  ensureCircle,
  listCircleCoaches,
  removeCoachFromCircle,
  type TeamAdmin,
} from "./circle-admin";

export { deleteOrphanClip, type ClipStore } from "./clip-admin";

export { AVATAR_BUCKET, avatarOf, isOwnAvatarFileId, newAvatarFileId } from "./avatar";

export { POSTER_BUCKET, posterIdFor, posterOf } from "./poster";

export { PROXY_BUCKET, proxyIdFor, proxyOf } from "./proxy";

export {
  isReactionEmoji,
  REACTION_EMOJI_MAX,
  REACTION_EMOJIS,
  REACTION_NAMES,
  type ReactionEmoji,
} from "./reaction";

export {
  avatarPermissions,
  posterPermissions,
  proxyPermissions,
  videoPermissions,
  exercisePermissions,
  invitePermissions,
  linkPermissions,
  bodyweightPermissions,
  sickDayPermissions,
  commentPermissions,
  healthHoldPermissions,
  withheldBodyweightPermissions,
  withheldVideoPermissions,
  circleCanRead,
  reactionPermissions,
  threadReadPermissions,
  profilePermissions,
  reviewPermissions,
  rollupPermissions,
  sessionPermissions,
  setPermissions,
  programPermissions,
  POLICIES,
  PROGRAM_TABLES,
  SERVER_ONLY_TABLES,
  USER_WRITABLE_TABLES,
  LIBRARY_TEAM_ID,
  writtenByServer,
  writtenByUser,
  type CodeOwner,
  type CommentAuthor,
  type ReviewParties,
  type PolicyTable,
  type ProgramOwner,
  type ProgramTable,
  type ServerTable,
  type WritableTable,
} from "./policy";

export type { RowWriter } from "./row-writer";

export { SICK_MAX_DAYS, SICK_NOTE_MAX, SICK_TABLE, inclusiveDays, isDayKey, normaliseSickNote, sickRangeProblem } from "./sick";

export { ensureLibraryTeam, libraryTeamMembers } from "./library-admin";

export {
  authenticRows,
  cascadeFor,
  contentProblem,
  expectedStamp,
  isAuthentic,
  ownerProof,
  verdictFor,
  VALIDATED_TABLES,
  type Cascade,
  type Verdict,
} from "./provenance";

export {
  createCoachLink,
  createExercise,
  createGlobalExercise,
  createInviteCode,
  createProfile,
  createSession,
  createSet,
  attachVideo,
  bodyweightRowId,
  callInSick,
  endSick,
  changeReaction,
  deleteBodyweight,
  deleteComment,
  deleteSet,
  deleteExercise,
  deleteSession,
  EXERCISE_IN_USE,
  normaliseSessionName,
  OWN_MESSAGE,
  reactToComment,
  removeReaction,
  renameExercise,
  setExerciseBodyweight,
  setExerciseKind,
  SESSION_HAS_SETS,
  SESSION_NAME_MAX,
  SET_HAS_COACH_COMMENTS,
  updateSession,
  finishSession,
  markSetReviewed,
  markThreadRead,
  threadReadRowId,
  normaliseExerciseName,
  postComment,
  recordBodyweight,
  reviseBodyweight,
  reactivateCoachLink,
  setProfileAvatar,
  renameGlobalExercise,
  restampGlobalExercise,
  revokeCoachLink,
  setGlobalExerciseBodyweight,
  setGlobalExerciseKind,
  setGlobalExerciseVideoDefault,
  unmarkSetReviewed,
  updateProfile,
  updateSet,
  writeRollup,
  type Actor,
  type CreateExerciseInput,
  type CreateInviteCodeInput,
  type CreateLinkInput,
  type CreateProfileInput,
  type CreateSessionInput,
  type ChangeReactionInput,
  type ReactToCommentInput,
  type CallInSickInput,
  type CreateSetInput,
  type EndSickInput,
  type DeleteExerciseGuard,
  type DeleteSessionGuard,
  type DeleteSetGuard,
  type UpdateSessionInput,
  type FinishSessionInput,
  type MarkReviewedInput,
  type MarkThreadReadInput,
  type PostCommentInput,
  type RecordBodyweightInput,
  type UpdateSetInput,
  type UpsertRollupInput,
  type WriteDeps,
} from "./write";

export {
  createPrescription,
  createProgram,
  createProgramBlock,
  createProgramDay,
  createProgramWeek,
  deletePrescription,
  updatePrescription,
  updateProgram,
  updateProgramBlock,
  updateProgramDay,
  updateProgramWeek,
  type CreateProgramInput,
  type ProgramScope,
} from "./program-write";
