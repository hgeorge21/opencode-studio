import { z } from 'zod';

export const HostKindSchema = z.enum(['local', 'ssh']);
export type HostKind = z.infer<typeof HostKindSchema>;

export const HostStatusSchema = z.enum(['connected', 'connecting', 'disconnected', 'error']);
export type HostStatus = z.infer<typeof HostStatusSchema>;

export const HostSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(80),
  kind: HostKindSchema,
  sshAlias: z.string().nullable().optional(),
  hostname: z.string().nullable().optional(),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().nullable().optional(),
  identityFile: z.string().nullable().optional(),
  proxyJump: z.string().nullable().optional(),
  useTailscaleSsh: z.boolean().default(false),
  remoteOpencodePort: z.number().int().min(1024).max(65535).default(4096),
  localTunnelPort: z.number().int().nullable().optional(),
  defaultWorkspace: z.string().nullable().optional(),
  status: HostStatusSchema.default('disconnected'),
  statusMessage: z.string().nullable().optional(),
  opencodeVersion: z.string().nullable().optional(),
  lastSeenAt: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type Host = z.infer<typeof HostSchema>;

export const CreateHostInputSchema = z.object({
  name: z.string().min(1).max(80),
  kind: HostKindSchema.default('ssh'),
  sshAlias: z.string().optional(),
  hostname: z.string().min(1).optional(),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().optional(),
  identityFile: z.string().optional(),
  proxyJump: z.string().optional(),
  useTailscaleSsh: z.boolean().default(false),
  remoteOpencodePort: z.number().int().min(1024).max(65535).default(4096),
  defaultWorkspace: z.string().optional(),
});
export type CreateHostInput = z.infer<typeof CreateHostInputSchema>;

export const DiscoveredHostSchema = z.object({
  source: z.enum(['ssh_config', 'tailscale']),
  name: z.string(),
  sshAlias: z.string().optional(),
  hostname: z.string(),
  port: z.number().int().default(22),
  username: z.string().optional(),
  identityFile: z.string().optional(),
  proxyJump: z.string().optional(),
  online: z.boolean().optional(),
  os: z.string().optional(),
});
export type DiscoveredHost = z.infer<typeof DiscoveredHostSchema>;

// Folders
export const FolderSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  name: z.string().min(1).max(80),
  color: z.string(),
  icon: z.string().default('folder'),
  sortOrder: z.number().int().default(0),
  isCollapsed: z.boolean().default(false),
  inheritColor: z.boolean().default(true),
  defaultHostId: z.string().nullable().optional(),
  defaultModel: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type Folder = z.infer<typeof FolderSchema>;

export const CreateFolderInputSchema = z.object({
  parentId: z.string().nullable().optional(),
  name: z.string().min(1).max(80),
  color: z.string().default('#3b82f6'),
  icon: z.string().default('folder'),
  inheritColor: z.boolean().default(true),
  defaultHostId: z.string().nullable().optional(),
  defaultModel: z.string().nullable().optional(),
});
export type CreateFolderInput = z.infer<typeof CreateFolderInputSchema>;

export const UpdateFolderInputSchema = z.object({
  parentId: z.string().nullable().optional(),
  name: z.string().min(1).max(80).optional(),
  color: z.string().optional(),
  icon: z.string().optional(),
  sortOrder: z.number().int().optional(),
  isCollapsed: z.boolean().optional(),
  inheritColor: z.boolean().optional(),
  defaultHostId: z.string().nullable().optional(),
  defaultModel: z.string().nullable().optional(),
});
export type UpdateFolderInput = z.infer<typeof UpdateFolderInputSchema>;

// GitHub Links
export const GitHubLinkKindSchema = z.enum(['pr', 'issue']);
export type GitHubLinkKind = z.infer<typeof GitHubLinkKindSchema>;

export const SessionLinkSchema = z.object({
  id: z.string(),
  sessionMetaId: z.string(),
  provider: z.enum(['github']).default('github'),
  kind: GitHubLinkKindSchema,
  repo: z.string(), // owner/repo
  number: z.number().int().positive(),
  url: z.string().url(),
  title: z.string(),
  state: z.string(), // open | closed | merged | draft
  ciStatus: z.enum(['success', 'failure', 'pending', 'neutral', 'unknown']).default('unknown'),
  reviewState: z.enum(['approved', 'changes_requested', 'review_required', 'commented', 'none']).default('none'),
  unresolvedThreads: z.number().int().default(0),
  labels: z.array(z.string()).default([]),
  autoDetected: z.boolean().default(false),
  syncedAt: z.string(),
});
export type SessionLink = z.infer<typeof SessionLinkSchema>;

export const CreateSessionLinkInputSchema = z.object({
  url: z.string().url().optional(),
  repo: z.string().optional(),
  kind: GitHubLinkKindSchema.optional(),
  number: z.number().int().positive().optional(),
});
export type CreateSessionLinkInput = z.infer<typeof CreateSessionLinkInputSchema>;

// Sessions
export const SessionStatusSchema = z.enum(['idle', 'running', 'waiting_approval', 'error']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionMetaSchema = z.object({
  id: z.string(),
  hostId: z.string(),
  opencodeSessionId: z.string(),
  folderId: z.string().nullable(),
  title: z.string(),
  titleLocked: z.boolean().optional(),
  colorOverride: z.string().nullable().optional(),
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  workspacePath: z.string().nullable().optional(),
  gitBranch: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  providerTier: z.enum(['google_ai_ultra', 'gemini_api', 'other']).default('google_ai_ultra'),
  status: SessionStatusSchema.default('idle'),
  pendingApprovalCount: z.number().int().default(0),
  lastActivityAt: z.string(),
  createdAt: z.string(),
  links: z.array(SessionLinkSchema).default([]),
});
export type SessionMeta = z.infer<typeof SessionMetaSchema>;

export const CreateSessionInputSchema = z.object({
  hostId: z.string().default('local'),
  folderId: z.string().nullable().optional(),
  title: z.string().min(1).max(160).optional(),
  workspacePath: z.string().optional(),
  gitBranch: z.string().min(1).max(160).optional(),
  createBranch: z.boolean().optional(),
  model: z.string().optional(),
});
export type CreateSessionInput = z.infer<typeof CreateSessionInputSchema>;

export const PromptAttachmentSchema = z.object({
  name: z.string().max(255).optional(),
  mime: z.string().min(1).max(120),
  dataUrl: z.string().min(1),
});
export type PromptAttachment = z.infer<typeof PromptAttachmentSchema>;

export const SkillInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  path: z.string().optional(),
});
export type SkillInfo = z.infer<typeof SkillInfoSchema>;

export const PromptSkillAttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  mention: z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
      text: z.string(),
    })
    .optional(),
});
export type PromptSkillAttachment = z.infer<typeof PromptSkillAttachmentSchema>;

export const PromptDeliveryModeSchema = z.enum(['queue', 'steer']);
export type PromptDeliveryMode = z.infer<typeof PromptDeliveryModeSchema>;

export const StudioPreferencesSchema = z.object({
  promptDeliveryMode: PromptDeliveryModeSchema.default('queue'),
});
export type StudioPreferences = z.infer<typeof StudioPreferencesSchema>;

export const UpdateSessionInputSchema = z.object({
  folderId: z.string().nullable().optional(),
  title: z.string().min(1).max(160).optional(),
  colorOverride: z.string().nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  model: z.string().nullable().optional(),
});
export type UpdateSessionInput = z.infer<typeof UpdateSessionInputSchema>;

export const MessagePartSchema = z.object({
  id: z.string(),
  type: z.enum(['text', 'reasoning', 'tool', 'file', 'image', 'diff', 'step']),
  text: z.string().optional(),
  toolName: z.string().optional(),
  toolState: z.enum(['pending', 'running', 'completed', 'error', 'approval_required']).optional(),
  toolInput: z.unknown().optional(),
  toolOutput: z.string().optional(),
  filePath: z.string().optional(),
  fileName: z.string().optional(),
  imageUrl: z.string().optional(),
  mime: z.string().optional(),
  diff: z.string().optional(),
  permissionId: z.string().optional(),
});
export type MessagePart = z.infer<typeof MessagePartSchema>;

export const SessionMessageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  createdAt: z.string(),
  model: z.string().optional(),
  parts: z.array(MessagePartSchema),
});
export type SessionMessage = z.infer<typeof SessionMessageSchema>;

export const PendingQuestionItemSchema = z.object({
  key: z.string().optional(),
  header: z.string().optional(),
  question: z.string(),
  multiple: z.boolean().optional(),
  options: z.array(
    z.object({
      label: z.string(),
      value: z.string().optional(),
      description: z.string().optional(),
    })
  ),
});

export const PendingQuestionSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  source: z.enum(['form', 'question']).default('form'),
  questions: z.array(PendingQuestionItemSchema),
});
export type PendingQuestion = z.infer<typeof PendingQuestionSchema>;

// Workspace Layouts (Desktop Dockview)
export const WorkspaceLayoutSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(80),
  scope: z.enum(['global', 'folder']).default('global'),
  folderId: z.string().nullable().optional(),
  dockviewJson: z.record(z.unknown()),
  updatedAt: z.string(),
});
export type WorkspaceLayout = z.infer<typeof WorkspaceLayoutSchema>;

// Automations
export const AutomationTriggerTypeSchema = z.enum(['cron', 'github_poll', 'webhook', 'manual']);
export type AutomationTriggerType = z.infer<typeof AutomationTriggerTypeSchema>;

export const ApprovalPolicySchema = z.enum(['read_only', 'ask_push', 'allowlist']);
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;

export const AutomationSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(120),
  enabled: z.boolean().default(true),
  triggerType: AutomationTriggerTypeSchema,
  triggerConfig: z.object({
    cron: z.string().optional(),
    timezone: z.string().default('America/New_York'),
    githubRepo: z.string().optional(),
    githubEvent: z.enum(['issue_labeled', 'pr_review_comment', 'ci_failure']).optional(),
    label: z.string().optional(),
    webhookToken: z.string().optional(),
  }),
  hostId: z.string().default('local'),
  workspacePath: z.string().nullable().optional(),
  folderId: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  promptTemplate: z.string().min(1),
  approvalPolicy: ApprovalPolicySchema.default('ask_push'),
  allowedTools: z.array(z.string()).default([]),
  notifyPush: z.boolean().default(true),
  lastRunAt: z.string().nullable().optional(),
  nextRunAt: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type Automation = z.infer<typeof AutomationSchema>;

export const CreateAutomationInputSchema = z.object({
  name: z.string().min(1).max(120),
  enabled: z.boolean().default(true),
  triggerType: AutomationTriggerTypeSchema,
  triggerConfig: AutomationSchema.shape.triggerConfig,
  hostId: z.string().default('local'),
  workspacePath: z.string().nullable().optional(),
  folderId: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  promptTemplate: z.string().min(1),
  approvalPolicy: ApprovalPolicySchema.default('ask_push'),
  allowedTools: z.array(z.string()).default([]),
  notifyPush: z.boolean().default(true),
});
export type CreateAutomationInput = z.infer<typeof CreateAutomationInputSchema>;

export const AutomationRunSchema = z.object({
  id: z.string(),
  automationId: z.string(),
  sessionMetaId: z.string().nullable(),
  status: z.enum(['queued', 'running', 'waiting_approval', 'succeeded', 'failed']),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  triggerPayload: z.record(z.unknown()).nullable().optional(),
});
export type AutomationRun = z.infer<typeof AutomationRunSchema>;

// Plugins
export const OpenCodePluginSchema = z.object({
  id: z.string(),
  name: z.string(),
  spec: z.string(),
  source: z.enum(['npm', 'git', 'local']),
  scope: z.enum(['global', 'project']),
  enabled: z.boolean().default(true),
  version: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  config: z.record(z.unknown()).optional(),
});
export type OpenCodePlugin = z.infer<typeof OpenCodePluginSchema>;

// Provider / Gemini Ultra Status
export const ProviderInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  connected: z.boolean(),
  authMethod: z.enum(['google_ai_ultra', 'api_key', 'oauth', 'unknown']),
  privacyNote: z.string().optional(),
  models: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      contextWindow: z.number().optional(),
    })
  ),
});
export type ProviderInfo = z.infer<typeof ProviderInfoSchema>;

// OpenCode Usage & Stats
export interface UsageTokenBreakdown {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface UsageModelStats {
  providerId: string;
  modelId: string;
  variant?: string;
  steps: number;
  tokens: UsageTokenBreakdown;
  cost: number;
}

export interface UsageMeter {
  percent: number;
  limited: boolean;
  resetsAt: number;
}

export interface UsageSummary {
  hostId: string;
  range?: { from: number; to: number };
  sessions: number;
  subagents: number;
  prompts: number;
  steps: number;
  activeDays: number;
  streak: number;
  cost: number;
  tokens: UsageTokenBreakdown;
  tools: {
    calls: number;
    succeeded: number;
    failed: number;
    unfinished: number;
  };
  models: UsageModelStats[];
  activity: Array<{ date: string; steps: number }>;
  limits?: {
    workspaceName?: string;
    usageURL?: string;
    go?: {
      rolling: UsageMeter;
      weekly: UsageMeter;
      monthly: UsageMeter;
    };
    budgets?: Array<{
      id: string;
      spent: number;
      limit: number;
      resetsAt: number;
    }>;
  } | null;
  error?: string;
}

// Push Subscriptions
export const PushSubscriptionInputSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  deviceLabel: z.string().optional(),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInputSchema>;

// Realtime Studio Event Envelope
export const StudioEventSchema = z.object({
  type: z.enum([
    'connected',
    'folder.changed',
    'session.changed',
    'session.message',
    'session.approval',
    'host.status',
    'link.updated',
    'automation.run',
    'plugin.changed',
    'settings.changed',
  ]),
  timestamp: z.string(),
  payload: z.unknown(),
});
export type StudioEvent = z.infer<typeof StudioEventSchema>;
