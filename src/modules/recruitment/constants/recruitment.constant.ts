import {
  DOC_MIME_TYPE,
  DOCX_MIME_TYPE,
} from '../../../common/utils/file-signature.util';

export const MAX_RESUME_FILE_SIZE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_RESUME_MIME_TYPES: readonly string[] = [
  'application/pdf',
  DOC_MIME_TYPE,
  DOCX_MIME_TYPE,
];
export const ALLOWED_JD_MIME_TYPES: readonly string[] = [
  'application/pdf',
  DOC_MIME_TYPE,
  DOCX_MIME_TYPE,
];
export const ALLOWED_TASK_ATTACHMENT_MIME_TYPES: readonly string[] = [
  'application/pdf',
  DOC_MIME_TYPE,
  DOCX_MIME_TYPE,
  'image/png',
  'image/jpeg',
];

export enum CandidateSource {
  MANAGER_UPLOAD = 'MANAGER_UPLOAD',
  EXECUTIVE_SOURCED = 'EXECUTIVE_SOURCED',
}

export enum RecruitmentClientStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  ON_HOLD = 'ON_HOLD',
  INACTIVE = 'INACTIVE',
}

export enum RecruitmentJobStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  OPEN = 'OPEN',
  ON_HOLD = 'ON_HOLD',
  CLOSED = 'CLOSED',
  CANCELLED = 'CANCELLED',
}

export const ELIGIBLE_APPLICATION_JOB_STATUSES: ReadonlySet<RecruitmentJobStatus> =
  new Set([RecruitmentJobStatus.OPEN, RecruitmentJobStatus.ACTIVE]);

export enum CandidateNoteType {
  GENERAL = 'GENERAL',
  SCREENING = 'SCREENING',
  SALARY = 'SALARY',
  AVAILABILITY = 'AVAILABILITY',
  INTERVIEW = 'INTERVIEW',
  DOCUMENTS = 'DOCUMENTS',
  OTHER = 'OTHER',
}

export enum RecruitmentPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  URGENT = 'URGENT',
}

export enum WorkModePreference {
  ONSITE = 'ONSITE',
  HYBRID = 'HYBRID',
  REMOTE = 'REMOTE',
}

export enum RecruitmentTaskStatus {
  DRAFT = 'DRAFT',
  ASSIGNED = 'ASSIGNED',
  ACCEPTED = 'ACCEPTED',
  IN_PROGRESS = 'IN_PROGRESS',
  ON_HOLD = 'ON_HOLD',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  REASSIGNED = 'REASSIGNED',
}

export const RECRUITMENT_TASK_TRANSITIONS: Readonly<
  Record<RecruitmentTaskStatus, readonly RecruitmentTaskStatus[]>
> = {
  [RecruitmentTaskStatus.DRAFT]: [
    RecruitmentTaskStatus.ASSIGNED,
    RecruitmentTaskStatus.CANCELLED,
  ],
  [RecruitmentTaskStatus.ASSIGNED]: [
    RecruitmentTaskStatus.ACCEPTED,
    RecruitmentTaskStatus.IN_PROGRESS,
    RecruitmentTaskStatus.ON_HOLD,
    RecruitmentTaskStatus.REASSIGNED,
    RecruitmentTaskStatus.CANCELLED,
  ],
  [RecruitmentTaskStatus.ACCEPTED]: [
    RecruitmentTaskStatus.IN_PROGRESS,
    RecruitmentTaskStatus.ON_HOLD,
    RecruitmentTaskStatus.COMPLETED,
    RecruitmentTaskStatus.REASSIGNED,
    RecruitmentTaskStatus.CANCELLED,
  ],
  [RecruitmentTaskStatus.IN_PROGRESS]: [
    RecruitmentTaskStatus.ON_HOLD,
    RecruitmentTaskStatus.COMPLETED,
    RecruitmentTaskStatus.REASSIGNED,
    RecruitmentTaskStatus.CANCELLED,
  ],
  [RecruitmentTaskStatus.ON_HOLD]: [
    RecruitmentTaskStatus.IN_PROGRESS,
    RecruitmentTaskStatus.ACCEPTED,
    RecruitmentTaskStatus.REASSIGNED,
    RecruitmentTaskStatus.CANCELLED,
  ],
  [RecruitmentTaskStatus.REASSIGNED]: [
    RecruitmentTaskStatus.ACCEPTED,
    RecruitmentTaskStatus.IN_PROGRESS,
    RecruitmentTaskStatus.ON_HOLD,
    RecruitmentTaskStatus.COMPLETED,
    RecruitmentTaskStatus.CANCELLED,
  ],
  [RecruitmentTaskStatus.COMPLETED]: [RecruitmentTaskStatus.IN_PROGRESS],
  [RecruitmentTaskStatus.CANCELLED]: [],
};

export const ACTIVE_TASK_SUBMISSION_STATUSES: ReadonlySet<RecruitmentTaskStatus> =
  new Set([
    RecruitmentTaskStatus.ASSIGNED,
    RecruitmentTaskStatus.ACCEPTED,
    RecruitmentTaskStatus.IN_PROGRESS,
    RecruitmentTaskStatus.REASSIGNED,
  ]);

export enum ApplicationStage {
  NEW = 'NEW',
  ASSIGNED = 'ASSIGNED',
  NOT_CONTACTED = 'NOT_CONTACTED',
  CONTACTED = 'CONTACTED',
  INTERESTED = 'INTERESTED',
  NOT_INTERESTED = 'NOT_INTERESTED',
  SCREENING = 'SCREENING',
  SHORTLIST_RECOMMENDED = 'SHORTLIST_RECOMMENDED',
  SHORTLISTED = 'SHORTLISTED',
  REJECTED = 'REJECTED',
  INTERVIEW_SCHEDULED = 'INTERVIEW_SCHEDULED',
  INTERVIEW_COMPLETED = 'INTERVIEW_COMPLETED',
  SELECTED = 'SELECTED',
  NOT_SELECTED = 'NOT_SELECTED',
  OFFER_RELEASED = 'OFFER_RELEASED',
  OFFER_ACCEPTED = 'OFFER_ACCEPTED',
  OFFER_DECLINED = 'OFFER_DECLINED',
  JOINED = 'JOINED',
  NOT_JOINED = 'NOT_JOINED',
  CLOSED = 'CLOSED',
}

export const APPLICATION_STAGE_TRANSITIONS: Readonly<
  Record<ApplicationStage, readonly ApplicationStage[]>
> = {
  [ApplicationStage.NEW]: [
    ApplicationStage.ASSIGNED,
    ApplicationStage.NOT_CONTACTED,
    ApplicationStage.CONTACTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.ASSIGNED]: [
    ApplicationStage.NOT_CONTACTED,
    ApplicationStage.CONTACTED,
    ApplicationStage.INTERESTED,
    ApplicationStage.NOT_INTERESTED,
    ApplicationStage.SCREENING,
    ApplicationStage.REJECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.NOT_CONTACTED]: [
    ApplicationStage.ASSIGNED,
    ApplicationStage.CONTACTED,
    ApplicationStage.INTERESTED,
    ApplicationStage.NOT_INTERESTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.CONTACTED]: [
    ApplicationStage.INTERESTED,
    ApplicationStage.NOT_INTERESTED,
    ApplicationStage.SCREENING,
    ApplicationStage.REJECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.INTERESTED]: [
    ApplicationStage.SCREENING,
    ApplicationStage.SHORTLIST_RECOMMENDED,
    ApplicationStage.SHORTLISTED,
    ApplicationStage.NOT_INTERESTED,
    ApplicationStage.REJECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.NOT_INTERESTED]: [
    ApplicationStage.CONTACTED,
    ApplicationStage.INTERESTED,
    ApplicationStage.REJECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.SCREENING]: [
    ApplicationStage.SHORTLIST_RECOMMENDED,
    ApplicationStage.SHORTLISTED,
    ApplicationStage.REJECTED,
    ApplicationStage.NOT_INTERESTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.SHORTLIST_RECOMMENDED]: [
    ApplicationStage.SHORTLISTED,
    ApplicationStage.REJECTED,
    ApplicationStage.SCREENING,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.SHORTLISTED]: [
    ApplicationStage.INTERVIEW_SCHEDULED,
    ApplicationStage.REJECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.REJECTED]: [ApplicationStage.CLOSED],
  [ApplicationStage.INTERVIEW_SCHEDULED]: [
    ApplicationStage.INTERVIEW_COMPLETED,
    ApplicationStage.REJECTED,
    ApplicationStage.NOT_SELECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.INTERVIEW_COMPLETED]: [
    ApplicationStage.INTERVIEW_SCHEDULED,
    ApplicationStage.SELECTED,
    ApplicationStage.NOT_SELECTED,
    ApplicationStage.REJECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.SELECTED]: [
    ApplicationStage.OFFER_RELEASED,
    ApplicationStage.NOT_SELECTED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.NOT_SELECTED]: [ApplicationStage.CLOSED],
  [ApplicationStage.OFFER_RELEASED]: [
    ApplicationStage.OFFER_ACCEPTED,
    ApplicationStage.OFFER_DECLINED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.OFFER_ACCEPTED]: [
    ApplicationStage.JOINED,
    ApplicationStage.NOT_JOINED,
    ApplicationStage.CLOSED,
  ],
  [ApplicationStage.OFFER_DECLINED]: [ApplicationStage.CLOSED],
  [ApplicationStage.JOINED]: [ApplicationStage.CLOSED],
  [ApplicationStage.NOT_JOINED]: [ApplicationStage.CLOSED],
  [ApplicationStage.CLOSED]: [],
};

export const MANAGER_ONLY_APPLICATION_STAGES: ReadonlySet<ApplicationStage> =
  new Set([
    ApplicationStage.SHORTLISTED,
    ApplicationStage.REJECTED,
    ApplicationStage.SELECTED,
    ApplicationStage.NOT_SELECTED,
    ApplicationStage.OFFER_RELEASED,
    ApplicationStage.OFFER_ACCEPTED,
    ApplicationStage.OFFER_DECLINED,
    ApplicationStage.JOINED,
    ApplicationStage.NOT_JOINED,
    ApplicationStage.CLOSED,
  ]);

export enum CallOutcomeStatus {
  CONNECTED = 'CONNECTED',
  NO_ANSWER = 'NO_ANSWER',
  BUSY = 'BUSY',
  SWITCHED_OFF = 'SWITCHED_OFF',
  INVALID_NUMBER = 'INVALID_NUMBER',
  CALL_DISCONNECTED = 'CALL_DISCONNECTED',
  CALL_BACK_REQUESTED = 'CALL_BACK_REQUESTED',
  NOT_INTERESTED = 'NOT_INTERESTED',
}

export enum CandidateInterest {
  INTERESTED = 'INTERESTED',
  NOT_INTERESTED = 'NOT_INTERESTED',
  MAYBE = 'MAYBE',
  NOT_APPLICABLE = 'NOT_APPLICABLE',
}

export enum NoticePeriodType {
  IMMEDIATE = 'IMMEDIATE',
  DAYS = 'DAYS',
  MONTHS = 'MONTHS',
  SERVING = 'SERVING',
}

export enum ScreeningResult {
  PENDING = 'PENDING',
  SUITABLE = 'SUITABLE',
  NOT_SUITABLE = 'NOT_SUITABLE',
  HOLD = 'HOLD',
}

export enum ShortlistDecision {
  PENDING = 'PENDING',
  RECOMMENDED = 'RECOMMENDED',
  NOT_RECOMMENDED = 'NOT_RECOMMENDED',
  FURTHER_DISCUSSION = 'FURTHER_DISCUSSION',
  SHORTLISTED = 'SHORTLISTED',
  REJECTED = 'REJECTED',
}

export enum InterviewRound {
  HR_SCREENING = 'HR_SCREENING',
  TECHNICAL = 'TECHNICAL',
  MANAGER = 'MANAGER',
  CLIENT_FINAL = 'CLIENT_FINAL',
  FINAL_HR = 'FINAL_HR',
}

export enum InterviewMode {
  IN_PERSON = 'IN_PERSON',
  VIDEO = 'VIDEO',
  PHONE = 'PHONE',
  CLIENT_PANEL = 'CLIENT_PANEL',
}

export enum InterviewStatus {
  SCHEDULED = 'SCHEDULED',
  RESCHEDULED = 'RESCHEDULED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  NO_SHOW = 'NO_SHOW',
}

export enum InterviewResult {
  PENDING = 'PENDING',
  CLEARED = 'CLEARED',
  REJECTED = 'REJECTED',
  ON_HOLD = 'ON_HOLD',
}

export enum CandidateFollowupStatus {
  PENDING = 'PENDING',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum InternalFollowupCategory {
  REQUEST_SELECTION_STATUS = 'REQUEST_SELECTION_STATUS',
  INTERVIEW_FEEDBACK_PENDING = 'INTERVIEW_FEEDBACK_PENDING',
  CLIENT_FEEDBACK_PENDING = 'CLIENT_FEEDBACK_PENDING',
  SELECTION_CONFIRMATION_REQUIRED = 'SELECTION_CONFIRMATION_REQUIRED',
  REJECTION_REASON_REQUIRED = 'REJECTION_REASON_REQUIRED',
  FURTHER_INTERVIEW_CONFIRMATION = 'FURTHER_INTERVIEW_CONFIRMATION',
  OFFER_STATUS_PENDING = 'OFFER_STATUS_PENDING',
  OFFER_ACCEPTANCE_CONFIRMATION = 'OFFER_ACCEPTANCE_CONFIRMATION',
  JOINING_CONFIRMATION_PENDING = 'JOINING_CONFIRMATION_PENDING',
  OTHER = 'OTHER',
}

export enum InternalFollowupStatus {
  NEW = 'NEW',
  ACKNOWLEDGED = 'ACKNOWLEDGED',
  IN_PROGRESS = 'IN_PROGRESS',
  WAITING_FOR_CLIENT = 'WAITING_FOR_CLIENT',
  MORE_INFORMATION_REQUIRED = 'MORE_INFORMATION_REQUIRED',
  RESPONSE_SUBMITTED = 'RESPONSE_SUBMITTED',
  REASSIGNED = 'REASSIGNED',
  REOPENED = 'REOPENED',
  RESOLVED = 'RESOLVED',
  CLOSED = 'CLOSED',
  CANCELLED = 'CANCELLED',
}

export enum ManagerResponseStatus {
  SELECTED = 'SELECTED',
  REJECTED = 'REJECTED',
  ON_HOLD = 'ON_HOLD',
  FURTHER_INTERVIEW_REQUIRED = 'FURTHER_INTERVIEW_REQUIRED',
  INTERVIEW_FEEDBACK_PENDING = 'INTERVIEW_FEEDBACK_PENDING',
  CLIENT_DECISION_PENDING = 'CLIENT_DECISION_PENDING',
  OFFER_IN_PROGRESS = 'OFFER_IN_PROGRESS',
  OFFER_RELEASED = 'OFFER_RELEASED',
  OFFER_ACCEPTED = 'OFFER_ACCEPTED',
  OFFER_DECLINED = 'OFFER_DECLINED',
  JOINING_PENDING = 'JOINING_PENDING',
  JOINED = 'JOINED',
  NOT_JOINED = 'NOT_JOINED',
  OTHER = 'OTHER',
}

export const TERMINAL_OR_VERIFIED_DECISION_RESPONSES: ReadonlySet<ManagerResponseStatus> =
  new Set([
    ManagerResponseStatus.SELECTED,
    ManagerResponseStatus.REJECTED,
    ManagerResponseStatus.OFFER_RELEASED,
    ManagerResponseStatus.OFFER_ACCEPTED,
    ManagerResponseStatus.OFFER_DECLINED,
    ManagerResponseStatus.JOINED,
    ManagerResponseStatus.NOT_JOINED,
  ]);

export enum ManagerFollowupCategory {
  CONFIRM_INTERVIEW_AVAILABILITY = 'CONFIRM_INTERVIEW_AVAILABILITY',
  CONFIRM_OFFER_ACCEPTANCE = 'CONFIRM_OFFER_ACCEPTANCE',
  VERIFY_JOINING_DATE = 'VERIFY_JOINING_DATE',
  COLLECT_PENDING_DOCUMENTS = 'COLLECT_PENDING_DOCUMENTS',
  CONFIRM_NOTICE_PERIOD_LWD = 'CONFIRM_NOTICE_PERIOD_LWD',
  ASK_INTERVIEW_FEEDBACK = 'ASK_INTERVIEW_FEEDBACK',
  REMIND_UPCOMING_INTERVIEW = 'REMIND_UPCOMING_INTERVIEW',
  CONFIRM_RELOCATION_WORK_MODE = 'CONFIRM_RELOCATION_WORK_MODE',
  VERIFY_CANDIDATE_INTEREST = 'VERIFY_CANDIDATE_INTEREST',
  OTHER = 'OTHER',
}

export enum ManagerFollowupStatus {
  ASSIGNED = 'ASSIGNED',
  ACCEPTED = 'ACCEPTED',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  ON_HOLD = 'ON_HOLD',
  REASSIGNED = 'REASSIGNED',
  REOPENED = 'REOPENED',
  CANCELLED = 'CANCELLED',
}

export const MANAGER_FOLLOWUP_TRANSITIONS: Readonly<
  Record<ManagerFollowupStatus, readonly ManagerFollowupStatus[]>
> = {
  [ManagerFollowupStatus.ASSIGNED]: [
    ManagerFollowupStatus.ACCEPTED,
    ManagerFollowupStatus.IN_PROGRESS,
    ManagerFollowupStatus.ON_HOLD,
    ManagerFollowupStatus.REASSIGNED,
    ManagerFollowupStatus.COMPLETED,
    ManagerFollowupStatus.CANCELLED,
  ],
  [ManagerFollowupStatus.ACCEPTED]: [
    ManagerFollowupStatus.IN_PROGRESS,
    ManagerFollowupStatus.ON_HOLD,
    ManagerFollowupStatus.COMPLETED,
    ManagerFollowupStatus.REASSIGNED,
    ManagerFollowupStatus.CANCELLED,
  ],
  [ManagerFollowupStatus.IN_PROGRESS]: [
    ManagerFollowupStatus.ON_HOLD,
    ManagerFollowupStatus.COMPLETED,
    ManagerFollowupStatus.REASSIGNED,
    ManagerFollowupStatus.CANCELLED,
  ],
  [ManagerFollowupStatus.ON_HOLD]: [
    ManagerFollowupStatus.IN_PROGRESS,
    ManagerFollowupStatus.ACCEPTED,
    ManagerFollowupStatus.COMPLETED,
    ManagerFollowupStatus.REASSIGNED,
    ManagerFollowupStatus.CANCELLED,
  ],
  [ManagerFollowupStatus.REASSIGNED]: [
    ManagerFollowupStatus.ACCEPTED,
    ManagerFollowupStatus.IN_PROGRESS,
    ManagerFollowupStatus.ON_HOLD,
    ManagerFollowupStatus.COMPLETED,
    ManagerFollowupStatus.CANCELLED,
  ],
  [ManagerFollowupStatus.COMPLETED]: [ManagerFollowupStatus.REOPENED],
  [ManagerFollowupStatus.REOPENED]: [
    ManagerFollowupStatus.ACCEPTED,
    ManagerFollowupStatus.IN_PROGRESS,
    ManagerFollowupStatus.COMPLETED,
    ManagerFollowupStatus.REASSIGNED,
    ManagerFollowupStatus.CANCELLED,
  ],
  [ManagerFollowupStatus.CANCELLED]: [],
};
