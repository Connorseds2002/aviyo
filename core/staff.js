// Staff structure: departments, positions and who holds them (Admin > Staff structure, web/pages/admin/staff.js).
// A member is in a department if they hold one of its positions: the website decides. A department's Discord role only follows that
// (external.js discordStaff gives it to the position holders and takes it away), it never makes anyone staff.
// Flight Operations departments review flights and manage the review rules; the CEO and DCEO change Admin > Settings.
import { q } from './db.js';

// The owner: the first account (pilot ID 0001), who set the site up. Always a full admin, in Flight Operations and CEO-level for
// Settings; may decide their own flights; only they change their own account (pilots.js canEdit). 2FA and security checks still apply.
export const OWNER_ID = 1;
export const isOwner = (user) => user?.id === OWNER_ID;

export async function departmentIdsOf(user) {
  if (!user?.id) return [];
  return (await q('SELECT DISTINCT department_id FROM staff_positions WHERE user_id = ? AND department_id IS NOT NULL').all(user.id)).map((r) => r.department_id);
}

// In a Flight Operations department. Full admins count too, so the site can't be locked out of flight review.
export async function isFlightOps(user) {
  if (!user?.id) return false;
  if (user.admin || isOwner(user)) return true;
  const ids = await departmentIdsOf(user);
  return ids.length > 0 && !!await q(`SELECT 1 FROM departments WHERE flight_ops = 1 AND id IN (${ids.map(() => '?').join(',')})`).get(...ids);
}

// Everyone else who can review flights (isFlightOps), and why: a full admin, or a Flight Operations position holder (set on the website).
// Suspended accounts don't count. While there's nobody else, a reviewer may decide their own flights, or nobody ever could.
// Returns [{ id, name, why }], empty when there's nobody else.
export async function otherReviewers(userId) {
  const rows = await q(`SELECT u.id, u.name, u.admin FROM users u WHERE u.id != ? AND u.suspended = 0 AND (u.admin = 1 OR u.id = ${OWNER_ID}
      OR EXISTS (SELECT 1 FROM staff_positions p JOIN departments d ON d.id = p.department_id WHERE p.user_id = u.id AND d.flight_ops = 1)) ORDER BY u.id`).all(userId);
  return rows.map((u) => ({ id: u.id, name: u.name, why: isOwner(u) ? 'owner' : u.admin ? 'full admin' : 'holds a Flight Operations position' }));
}

// Holds the CEO or DCEO position. While neither is filled, full admins stand in, so someone can still change the settings.
export async function isExec(user) {
  if (!user?.id) return false;
  if (isOwner(user)) return true;
  if (await q("SELECT 1 FROM staff_positions WHERE user_id = ? AND role IN ('ceo', 'dceo')").get(user.id)) return true;
  return !!user.admin && !await q("SELECT 1 FROM staff_positions WHERE user_id IS NOT NULL AND role IN ('ceo', 'dceo')").get();
}

// The hierarchy, top first: every position with its department and holder.
export const hierarchy = async () => await q(`SELECT p.*, d.name department, u.name holder, u.id holder_id FROM staff_positions p
  LEFT JOIN departments d ON d.id = p.department_id LEFT JOIN users u ON u.id = p.user_id
  ORDER BY p.level, COALESCE(d.sort, 999), p.sort, p.id`).all();

// Which of these user rows are staff, found with two queries however many there are. The same answer as isStaff in auth.js:
// any admin permission, a Flight Operations position, or the CEO / DCEO position.
export async function staffAmong(users) {
  const staff = new Set();
  const rest = [];
  for (const u of users) {
    // 'pireps' only counts for Flight Operations (permsOf in auth.js drops it for anyone else), so it doesn't make someone staff here.
    const given = new Set(String(u.perms || '').split(',').filter(Boolean));
    given.delete('pireps');
    if (u.admin || isOwner(u) || given.size) staff.add(u.id); else rest.push(u);
  }
  if (!rest.length) return staff;
  const ids = rest.map((u) => u.id);
  const held = await q(`SELECT DISTINCT p.user_id FROM staff_positions p LEFT JOIN departments d ON d.id = p.department_id
    WHERE p.user_id IN (${ids.map(() => '?').join(',')}) AND (p.role IN ('ceo', 'dceo') OR d.flight_ops = 1)`).all(...ids);
  for (const r of held) staff.add(r.user_id);
  return staff;
}
