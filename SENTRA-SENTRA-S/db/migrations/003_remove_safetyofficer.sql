-- Migration 003: Remove Safety Officer role from active use.
-- Safety officers no longer log in. Deactivate existing accounts and
-- revoke all role_permissions for the safetyofficer role.
-- The role row itself is kept so foreign keys on existing data stay intact.
-- Do NOT drop tables or delete incident history.

-- Deactivate all active safetyofficer accounts so they cannot log in.
UPDATE users
SET status = 'Inactive', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
WHERE role_id = (SELECT id FROM roles WHERE name = 'safetyofficer')
  AND status != 'Inactive';

-- Revoke every permission from the safetyofficer role.
UPDATE role_permissions
SET granted = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
WHERE role_id = (SELECT id FROM roles WHERE name = 'safetyofficer');

-- Remove safetyofficer from the emergency alert recipient roles setting.
UPDATE system_settings
SET value = REPLACE(REPLACE(value, ',safetyofficer', ''), 'safetyofficer,', '')
WHERE key = 'emergency_alert_recipient_roles'
  AND value LIKE '%safetyofficer%';
