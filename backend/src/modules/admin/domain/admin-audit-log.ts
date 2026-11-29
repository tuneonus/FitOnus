export type AuditAction =
  | 'admin.login'
  | 'admin.logout'
  | 'admin.password_change'
  | 'admin.settings_update'
  | 'admin.gemini_config_update'
  | 'admin.gemini_key_update'
  | 'admin.gemini_key_rollback'
  | 'user.suspend'
  | 'user.reactivate'
  | 'user.role_change'
  | 'profile.view_metadata'
  | 'notification.create'
  | 'notification.update'
  | 'notification.schedule'
  | 'notification.cancel'
  | 'notification.image_upload'
  // Monetization (M04): admin subscription and AI allowance changes
  | 'subscription.grant'
  | 'subscription.extend'
  | 'subscription.change_plan'
  | 'subscription.revoke'
  | 'subscription.allowance_policy_set'
  | 'subscription.allowance_policy_remove'
  | 'subscription.feature_weight_set'
  | 'subscription.allowance_adjustment_create'
  | 'subscription.allowance_adjustment_revoke'
  | 'subscription.access_request_approve'
  | 'subscription.access_request_reject';

export interface AdminAuditLog {
  id: string;
  adminId: string;
  action: AuditAction;
  targetUserId: string | null;
  details: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
}
