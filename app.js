// =====================================================================
// AiPass Lamphun — Phase 4 Complete Application Logic
// ครอบคลุม:
//   - เปลี่ยนรหัสผ่านด้วยตนเอง (Self-Service) + บังคับเปลี่ยนครั้งแรก + จัดการผู้ใช้/รีเซ็ต
//   - ระบบตรวจรับรอง 2 ชั้น (ตำบล -> อำเภอ -> จังหวัด) พร้อมล็อกปุ่มส่งจังหวัดหากตรวจตำบลไม่ครบ 100%
//   - หน้ารายงานสรุปผล 9 หน่วยงาน (รวมจังหวัด) & Top 10 (ตารางสรุป Ai Pass, บุคลากร 6 ประเภท/3 กลุ่ม, Leaderboard, Top 10)
//   - แฟ้มผลงานรายบุคคล (A4 E-Portfolio) สั่งพิมพ์/PDF
//   - จัดสรรยอด Top-Down + ระบบเตือนไม่ลงตัว + จัดการหลักสูตร + Multi-Select + DOLE LD / Gemini Enterprise
// =====================================================================

const db = window.supabase.createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_KEY);

// State หลัก
let currentUser = null;
let sessionOperator = null;
let staffRosterCache = [];
let staffCompletedCourseIds = new Set();
let staffFormMode = 'existing';
let studentRosterCache = [];
let studentFormMode = 'existing';

// ======================== SUPABASE PAGINATION HELPER (UNLOCK 1,000-ROW LIMIT) ========================
async function fetchAllRows(buildQueryFn, pageSize = 1000) {
  const all = [];
  let from = 0;
  while (true) {
    const q = buildQueryFn().range(from, from + pageSize - 1);
    const { data, error } = await q;
    if (error) return { data: all.length ? all : [], error };
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return { data: all, error: null };
}

// ======================== PDPA & RECORD PERMISSION HELPERS ========================
function canViewPersonalNames() {
  return !!currentUser;
}

// แสดงเฉพาะคำนำหน้า+ชื่อจริง โดยไม่แสดงนามสกุล (สำหรับคุ้มครองข้อมูลส่วนบุคคล PDPA)
function formatFirstNameOnly(fullName) {
  const s = String(fullName || '').trim().replace(/\s+/g, ' ');
  if (!s) return '-';
  const prefixRe = /^(ว่าที่\s*ร\.ต\.(?:หญิง)?|ว่าที่ร้อยตรี(?:หญิง)?|ว่าที่ร้อยโท(?:หญิง)?|ว่าที่ร้อยเอก(?:หญิง)?|ดร\.|ผศ\.|รศ\.|ศ\.|น\.ส\.|นางสาว|นาง|นาย|ด\.ช\.|ด\.ญ\.|เด็กชาย|เด็กหญิง|จ\.ส\.อ\.|ส\.อ\.|ร\.ต\.ต\.|ร\.ต\.ท\.|ร\.ต\.อ\.|พ\.ต\.ต\.|พ\.ต\.ท\.|พ\.ต\.อ\.)\s*/;
  const m = s.match(prefixRe);
  if (m) {
    const prefix = m[0];
    const rest = s.slice(prefix.length).trim();
    if (!rest) return s;
    const firstWord = rest.split(' ')[0];
    return `${prefix}${firstWord}`.trim();
  }
  return s.split(' ')[0];
}

function canManagePersonRecord(groupType, row) {
  if (!currentUser) return false;
  if (currentUser.role === 'super_admin') return true;
  if (currentUser.role === 'district_admin') {
    return String(row.unit_id || row.unitId || '') === String(currentUser.unit_id || '');
  }
  if (currentUser.role === 'subdistrict_admin') {
    const uOk = String(row.unit_id || row.unitId || '') === String(currentUser.unit_id || '');
    const sId = row.subdistrict_id !== undefined ? row.subdistrict_id : row.subdistrictId;
    return uOk && String(sId || '') === String(currentUser.subdistrict_id || '');
  }
  if (currentUser.role === 'staff' && groupType === 'staff') {
    const id = row.staff_id || row.refId;
    return String(id || '') === String(currentUser.staff_id || '');
  }
  return false;
}

function canDeletePersonRecord(groupType, row) {
  if (!currentUser || currentUser.role === 'staff') return false;
  return canManagePersonRecord(groupType, row);
}

function renderPdpaLockRowHtml(colspan, label = 'รายชื่อบุคคล') {
  return `
    <tr>
      <td colspan="${colspan}" class="py-8 px-4 text-center bg-[#FAF8F5]/70">
        <div class="max-w-md mx-auto space-y-2.5">
          <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FEF7E6] border border-[#F3E2BA] text-[#855A18] text-xs font-semibold">
            🔒 คุ้มครองข้อมูลส่วนบุคคล (PDPA)
          </div>
          <p class="text-xs text-[#4A5550]">สงวนสิทธิ์การแสดง${label}เฉพาะเจ้าหน้าที่และสถานศึกษาที่เข้าสู่ระบบแล้ว (ตามขอบเขตสิทธิ์จังหวัด / อำเภอ / ตำบล)</p>
          <button type="button" onclick="openLoginModal()" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#3D7A68] text-white text-xs font-medium hover:bg-[#2C5C4E] transition shadow-xs">
            เข้าสู่ระบบเพื่อดูรายชื่อ
          </button>
        </div>
      </td>
    </tr>
  `;
}
let allTerms = [];
let activeTermId = 1;
let activeTermCode = '2/2569';
let activeRoundId = 1;
let allUnits = [];
let allSubdistricts = [];
let allCourses = [];
let graduatesData = [];
let currentProvinceQuotas = [];
let currentDistrictTarget = { primary: 0, junior: 0, senior: 0, vocational: 0 };

// Phase 4 States
let staffDirectiveRows = [];
let staffViewMode = '6cat';
let staffChartInstance = null;
let areaRankingRows = [];
let top10CourseRows = [];
let top10ScoreRows = [];
let usageReportRecords = [];
let usageReportGroupFilter = 'all';
let manageUsersList = [];
let portfolioStaffList = [];
let districtVerifyCache = { unitId: null, canSubmit: false, rows: [], totalStats: {} };

function ensureInlineFavicon() {
  if (!document.querySelector('link[rel*="icon"]')) {
    const link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    link.href = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"%3E%3Crect width="64" height="64" rx="16" fill="%233D7A68"/%3E%3Ctext x="50%25" y="54%25" dominant-baseline="middle" text-anchor="middle" fill="%23FFFFFF" font-family="sans-serif" font-weight="700" font-size="28"%3EAI%3C/text%3E%3C/svg%3E';
    document.head.appendChild(link);
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  ensureInlineFavicon();
  lucide.createIcons();
  setupMobileSidebar();
  restoreSession();
  await loadMasterData();
  evaluateDualTrackForm('staff');
  evaluateDualTrackForm('student');
  evaluatePublicTrackForm();
  await loadDashboardData();
});

// ======================== HELPER: AUDIT LOG ========================
async function writeAuditLog(logType, actionTitle, details = '') {
  try {
    let actorName = currentUser ? currentUser.full_name : 'ผู้ใช้งานทั่วไป';
    if (currentUser && currentUser.role !== 'staff' && sessionOperator && sessionOperator.full_name) {
      actorName = `${sessionOperator.full_name} [${currentUser.full_name}]`;
    }
    await db.from('system_logs_and_tickets').insert([{
      log_type: logType,
      actor_username: currentUser ? currentUser.username : 'public',
      actor_name: actorName,
      unit_id: currentUser ? currentUser.unit_id : null,
      action_title: actionTitle,
      details: details,
      status: 'closed'
    }]);
  } catch (e) {
    console.warn('Audit log skipped:', e.message);
  }
}

// ======================== MOBILE SIDEBAR & NAVIGATION ========================
function setupMobileSidebar() {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebarOverlay');
  const openBtn = document.getElementById('mobileMenuBtn');
  const closeBtn = document.getElementById('closeSidebarBtn');
  const toggle = (show) => {
    sidebar.classList.toggle('-translate-x-full', !show);
    overlay.classList.toggle('hidden', !show);
  };
  if (openBtn) openBtn.addEventListener('click', () => toggle(true));
  if (closeBtn) closeBtn.addEventListener('click', () => toggle(false));
  if (overlay) overlay.addEventListener('click', () => toggle(false));
}

function getSidebarNavElement(pageId) {
  return document.getElementById(`nav-${pageId}`)
    || document.querySelector(`#sidebar [onclick*="switchPage('${pageId}')"], #sidebar [onclick*='switchPage("${pageId}")']`);
}

function canAccessFormPage(pageId) {
  if (!currentUser) {
    // หน้าแรก (ก่อนเข้าสู่ระบบ): ปิดการเข้าถึงฟอร์มบุคลากรและนักศึกษา (เปิดเฉพาะรายงานสำหรับประชาชน)
    if (pageId === 'form-staff' || pageId === 'form-student') return false;
    return true;
  }
  const role = currentUser.role;
  if (pageId === 'form-staff' && ['district_admin', 'subdistrict_admin'].includes(role)) return false;
  if ((pageId === 'form-student' || pageId === 'form-public') && role === 'staff') return false;
  return true;
}

function switchPage(pageId) {
  // ปิดเมนูจากหน้าแรกสำหรับผู้ที่ยังไม่เข้าสู่ระบบ: รายงานบุคลากร, รายงานนักศึกษา, แฟ้มผลงาน (A4), จัดการรายชื่อหลักสูตร
  if (!currentUser && ['form-staff', 'form-student', 'portfolio', 'courses'].includes(pageId)) {
    Swal.fire({
      icon: 'info',
      title: 'กรุณาเข้าสู่ระบบก่อนใช้งานเมนูนี้',
      text: 'เมนูรายงานสำหรับบุคลากร, รายงานสำหรับนักศึกษา, แฟ้มผลงานรายบุคคล (A4) และจัดการรายชื่อหลักสูตร สงวนสิทธิ์เฉพาะผู้ใช้งานที่เข้าสู่ระบบแล้วเท่านั้น',
      showCancelButton: true,
      confirmButtonText: 'เข้าสู่ระบบตอนนี้',
      cancelButtonText: 'ปิด',
      confirmButtonColor: '#3D7A68'
    }).then((r) => {
      if (r.isConfirmed) openLoginModal();
    });
    return;
  }
  if (pageId === 'audit-backup' && (!currentUser || currentUser.role !== 'super_admin')) {
    Swal.fire({
      icon: 'warning',
      title: 'สงวนสิทธิ์เฉพาะแอดมินจังหวัด',
      text: 'เมนูประวัติการใช้งานระบบ (Audit Logs) และสำรองฐานข้อมูลแสดงเฉพาะสิทธิ์แอดมินจังหวัดลำพูนเท่านั้น',
      confirmButtonColor: '#3D7A68'
    });
    return;
  }
  if (pageId === 'users' && (!currentUser || !['super_admin', 'district_admin'].includes(currentUser.role))) {
    Swal.fire({
      icon: 'warning',
      title: 'สงวนสิทธิ์เฉพาะผู้ดูแลระบบ',
      text: 'เมนูจัดการบัญชีผู้ใช้งานและรีเซ็ตรหัสผ่านสงวนสิทธิ์เฉพาะแอดมินจังหวัดและแอดมินระดับอำเภอเท่านั้น',
      confirmButtonColor: '#3D7A68'
    });
    return;
  }
  if (!canAccessFormPage(pageId)) {
    const isStaffOnlyMsg = pageId === 'form-staff'
      ? 'บัญชีสถานศึกษา (อำเภอ / ศกร.ระดับตำบล) ใช้สำหรับรายงานข้อมูลนักศึกษาและประชาชนเท่านั้น กรุณาเข้าสู่ระบบด้วยบัญชีบุคลากรเพื่อรายงานข้อมูลบุคลากร'
      : 'บัญชีบุคลากรใช้สำหรับรายงานข้อมูลบุคลากรเท่านั้น การรายงานข้อมูลนักศึกษาและประชาชนให้บันทึกผ่านบัญชีสถานศึกษา (อำเภอ / ศกร.ระดับตำบล)';
    Swal.fire({ icon: 'info', title: 'จำกัดสิทธิ์เมนูตามประเภทบัญชี', text: isStaffOnlyMsg, confirmButtonColor: '#3D7A68' });
    return;
  }
  document.querySelectorAll('.page-section').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
  const target = document.getElementById(`page-${pageId}`);
  const nav = document.getElementById(`nav-${pageId}`);
  if (target) target.classList.remove('hidden');
  if (nav) nav.classList.add('active');

  document.getElementById('sidebar').classList.add('-translate-x-full');
  document.getElementById('sidebarOverlay').classList.add('hidden');

  if (pageId === 'dashboard') loadDashboardData();
  if (pageId === 'individual') loadIndividualReportPage();
  if (pageId === 'infographic') loadInfographicPage();
  if (pageId === 'aipass9-info') loadAiPass9InfoPage();
  if (pageId === 'directive') loadDirectivePage();
  if (pageId === 'verification') loadVerificationPage();
  if (pageId === 'portfolio') loadPortfolioStaffList();
  if (pageId === 'graduates') loadGraduatesTable();
  if (pageId === 'quotas') loadQuotaManagement();
  if (pageId === 'courses') renderCourseCatalogTable();
  if (pageId === 'users') loadUsersManagement();
  if (pageId === 'audit-backup') loadAuditBackupPage();
  if (pageId === 'form-staff') { evaluateDualTrackForm('staff'); loadStaffRosterForForm(); loadGroupReportList('staff'); }
  if (pageId === 'form-student') { ensureStudentRolloverButtons(); evaluateDualTrackForm('student'); loadStudentRosterForForm(); loadGroupReportList('student'); }
  if (pageId === 'form-public') { syncPublicOccupationOtherField(); evaluatePublicTrackForm(); loadGroupReportList('public'); }
  lucide.createIcons();
}

// ======================== LOGIN, CHANGE PASSWORD & RBAC ========================
function getSessionToken() {
  return localStorage.getItem('aipass_lpn_session_token') || '';
}

function setSessionToken(token) {
  if (token) localStorage.setItem('aipass_lpn_session_token', token);
  else localStorage.removeItem('aipass_lpn_session_token');
}

async function handleSessionExpiredIfNeeded(rpcRes) {
  if (rpcRes && rpcRes.code === 'SESSION_EXPIRED') {
    const res = await Swal.fire({
      icon: 'warning',
      title: 'เซสชันหมดอายุหรือไม่ถูกต้อง',
      text: rpcRes.message || 'กรุณาออกจากระบบและเข้าสู่ระบบใหม่อีกครั้งเพื่อรับ Session Token ล่าสุด',
      showCancelButton: true,
      confirmButtonText: 'เข้าสู่ระบบใหม่ทันที',
      confirmButtonColor: '#3D7A68',
      cancelButtonText: 'ปิด'
    });
    setSessionToken(null);
    currentUser = null;
    sessionOperator = null;
    localStorage.removeItem('aipass_lpn_user');
    localStorage.removeItem('aipass_lpn_operator');
    applyRoleUI();
    if (res.isConfirmed) openLoginModal();
    return true;
  }
  return false;
}

function restoreSession() {
  try {
    const saved = localStorage.getItem('aipass_lpn_user');
    if (saved) {
      currentUser = JSON.parse(saved);
      let dirty = false;
      if (currentUser && 'password_hash' in currentUser) {
        delete currentUser.password_hash;
        dirty = true;
      }
      if (currentUser && 'session_token' in currentUser) {
        if (!getSessionToken() && currentUser.session_token) setSessionToken(currentUser.session_token);
        delete currentUser.session_token;
        dirty = true;
      }
      if (dirty) localStorage.setItem('aipass_lpn_user', JSON.stringify(currentUser));
    }
    const savedOp = localStorage.getItem('aipass_lpn_operator');
    if (savedOp) sessionOperator = JSON.parse(savedOp);
  } catch (e) { currentUser = null; sessionOperator = null; }
  applyRoleUI();
}

// ======================== STRICT RBAC 3-LEVEL ACCESS SCOPE ========================
// ระดับจังหวัด (super_admin)  : ดูได้ทั้งจังหวัด + สลับดูราย สกร.ระดับอำเภอ และ ศกร.ระดับตำบล ได้ทุกแห่ง
// ระดับอำเภอ (district_admin) : ล็อกเฉพาะ สกร.ระดับอำเภอของตนเอง (ดูอำเภอและ ศกร.ระดับตำบล ในสังกัดได้)
// ระดับตำบล (subdistrict_admin): ล็อกเฉพาะ ศกร.ระดับตำบลของตนเองเท่านั้น
// บุคลากร 138 คน (staff)       : ถ้ามี subdistrict_id -> ล็อกเฉพาะตำบลตน | ถ้าไม่มี -> ล็อกเฉพาะอำเภอ/หน่วยงานตน
let activeScopeSelection = { unitId: '', subdistrictId: '' };

function getUserAccessScope() {
  if (!currentUser || currentUser.role === 'super_admin') {
    return {
      isLocked: false,
      roleLevel: 'province',
      lockedUnitId: null,
      lockedSubId: null,
      canSelectUnit: true,
      canSelectSub: true
    };
  }
  const role = currentUser.role;
  const uId = currentUser.unit_id ? String(currentUser.unit_id) : null;
  const sId = currentUser.subdistrict_id ? String(currentUser.subdistrict_id) : null;

  if (role === 'subdistrict_admin') {
    return {
      isLocked: true,
      roleLevel: 'subdistrict',
      lockedUnitId: uId,
      lockedSubId: sId,
      canSelectUnit: false,
      canSelectSub: false
    };
  }
  if (role === 'district_admin') {
    return {
      isLocked: true,
      roleLevel: 'district',
      lockedUnitId: uId,
      lockedSubId: null,
      canSelectUnit: false,
      canSelectSub: true
    };
  }
  // role === 'staff' (บุคลากร 138 คน)
  if (sId) {
    return {
      isLocked: true,
      roleLevel: 'subdistrict',
      lockedUnitId: uId,
      lockedSubId: sId,
      canSelectUnit: false,
      canSelectSub: false
    };
  }
  const uObj = allUnits.find(u => String(u.unit_id) === String(uId));
  const isProvOffice = uObj && uObj.unit_type === 'province';
  return {
    isLocked: true,
    roleLevel: 'district',
    lockedUnitId: uId,
    lockedSubId: null,
    canSelectUnit: false,
    canSelectSub: !isProvOffice
  };
}

function getActiveDashboardScope() {
  const access = getUserAccessScope();
  const unitId = access.canSelectUnit ? (activeScopeSelection.unitId || '') : (access.lockedUnitId || '');
  const subdistrictId = access.canSelectSub ? (activeScopeSelection.subdistrictId || '') : (access.lockedSubId || '');

  const uObj = allUnits.find(u => String(u.unit_id) === String(unitId));
  const sObj = allSubdistricts.find(s => String(s.subdistrict_id) === String(subdistrictId));

  let level = 'province';
  let label = 'จังหวัดลำพูน';
  let shortSlug = 'ทั้งจังหวัดลำพูน';
  if (subdistrictId && sObj) {
    level = 'subdistrict';
    label = sObj.subdistrict_name;
    shortSlug = sObj.subdistrict_name.replace(/\s+/g, '_');
  } else if (unitId && uObj) {
    level = 'district';
    label = uObj.unit_name;
    shortSlug = uObj.unit_code || uObj.unit_name.replace(/\s+/g, '_');
  }

  return {
    ...access,
    level,
    unitId,
    subdistrictId,
    unitObj: uObj || null,
    subObj: sObj || null,
    label,
    shortSlug
  };
}

function syncScopeControlsToUser() {
  const access = getUserAccessScope();
  if (!access.canSelectUnit) activeScopeSelection.unitId = access.lockedUnitId || '';
  if (!access.canSelectSub) activeScopeSelection.subdistrictId = access.lockedSubId || '';

  const uSel = document.getElementById('dashScopeUnit');
  const sSel = document.getElementById('dashScopeSub');
  const badge = document.getElementById('dashScopeLockBadge');

  if (uSel && allUnits.length) {
    if (access.canSelectUnit) {
      uSel.innerHTML = '<option value="">ภาพรวมทั้งจังหวัดลำพูน (9 หน่วยงาน)</option>' +
        allUnits.map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
      uSel.value = activeScopeSelection.unitId || '';
      uSel.disabled = false;
    } else {
      const ownUnit = allUnits.find(u => String(u.unit_id) === String(access.lockedUnitId));
      uSel.innerHTML = ownUnit
        ? `<option value="${ownUnit.unit_id}">${ownUnit.unit_name}</option>`
        : '<option value="">หน่วยงานของตนเอง</option>';
      uSel.value = access.lockedUnitId || '';
      uSel.disabled = true;
    }
  }

  if (sSel) {
    const curUnit = uSel ? uSel.value : (activeScopeSelection.unitId || '');
    const subs = allSubdistricts.filter(s => String(s.unit_id) === String(curUnit));
    if (!access.canSelectSub) {
      if (access.lockedSubId) {
        const ownSub = allSubdistricts.find(s => String(s.subdistrict_id) === String(access.lockedSubId));
        sSel.innerHTML = ownSub
          ? `<option value="${ownSub.subdistrict_id}">${ownSub.subdistrict_name}</option>`
          : '<option value="">ศกร.ระดับตำบลของตนเอง</option>';
        sSel.value = access.lockedSubId;
      } else {
        sSel.innerHTML = '<option value="">เฉพาะหน่วยงานต้นสังกัด (ไม่มีตำบล)</option>';
        sSel.value = '';
      }
      sSel.disabled = true;
    } else if (!curUnit || !subs.length) {
      sSel.innerHTML = curUnit
        ? '<option value="">สำนักงานจังหวัด (ไม่มีตำบลในสังกัด)</option>'
        : '<option value="">ภาพรวมทุก ศกร.ระดับตำบล (เลือกอำเภอก่อน)</option>';
      sSel.value = '';
      sSel.disabled = true;
    } else {
      sSel.innerHTML = '<option value="">ภาพรวมทั้งอำเภอ (ทุก ศกร.ระดับตำบล)</option>' +
        subs.map(s => `<option value="${s.subdistrict_id}">${s.subdistrict_name}</option>`).join('');
      sSel.value = subs.some(s => String(s.subdistrict_id) === String(activeScopeSelection.subdistrictId))
        ? activeScopeSelection.subdistrictId
        : '';
      activeScopeSelection.subdistrictId = sSel.value;
      sSel.disabled = false;
    }
  }

  if (badge) {
    const sc = getActiveDashboardScope();
    if (!access.isLocked) {
      badge.textContent = sc.level === 'province'
        ? 'กำลังแสดงภาพรวมทั้งจังหวัดลำพูน (สามารถเลือกดูราย สกร.ระดับอำเภอ และ ศกร.ระดับตำบล ได้)'
        : `กำลังเจาะลึกพื้นที่: ${sc.label}${sc.level === 'subdistrict' && sc.unitObj ? ' · ' + sc.unitObj.unit_name : ''}`;
    } else if (access.roleLevel === 'subdistrict') {
      badge.textContent = `🔒 ล็อกสิทธิ์ระดับตำบล: ดูและจัดการข้อมูลได้เฉพาะ ${sc.label} เท่านั้น`;
    } else {
      badge.textContent = `🔒 ล็อกสิทธิ์ระดับอำเภอ: ดูได้เฉพาะ ${sc.unitObj ? sc.unitObj.unit_name : 'อำเภอของตนเอง'} และ ศกร.ระดับตำบลในสังกัด`;
    }
  }

  // ล็อกฟอร์มส่งรายงาน (บุคลากร / นักศึกษา / ประชาชน) ตามสิทธิ์อำเภอ/ตำบล
  applyFormScopeLocks();
}

function applyFormScopeLocks() {
  const access = getUserAccessScope();
  const pairs = [
    { u: 'staff_unit_id', s: 'staff_subdistrict_id', special: false },
    { u: 'student_unit_id', s: 'student_subdistrict_id', special: true },
    { u: 'public_unit_id', s: 'public_subdistrict_id', special: false }
  ];
  pairs.forEach(p => {
    const uEl = document.getElementById(p.u);
    const sEl = document.getElementById(p.s);
    if (!uEl || !sEl) return;
    if (access.isLocked && access.lockedUnitId) {
      const hasOpt = Array.from(uEl.options).some(o => String(o.value) === String(access.lockedUnitId));
      if (hasOpt) uEl.value = access.lockedUnitId;
      uEl.disabled = !access.canSelectUnit && hasOpt;
      populateSubdistricts(p.u, p.s, p.special);
      if (access.lockedSubId) {
        const hasSubOpt = Array.from(sEl.options).some(o => String(o.value) === String(access.lockedSubId));
        if (hasSubOpt) sEl.value = access.lockedSubId;
        sEl.disabled = !access.canSelectSub && hasSubOpt;
      } else {
        sEl.disabled = false;
      }
    } else {
      uEl.disabled = false;
      sEl.disabled = false;
    }
  });
}

function onDashScopeUnitChange() {
  const uSel = document.getElementById('dashScopeUnit');
  activeScopeSelection.unitId = uSel ? uSel.value : '';
  activeScopeSelection.subdistrictId = '';
  syncScopeControlsToUser();
  loadDashboardData();
}

function onDashScopeSubChange() {
  const sSel = document.getElementById('dashScopeSub');
  activeScopeSelection.subdistrictId = sSel ? sSel.value : '';
  syncScopeControlsToUser();
  loadDashboardData();
}

function applyRoleUI() {
  const isLoggedIn = !!currentUser;
  const isSuper = currentUser && currentUser.role === 'super_admin';
  const isDistrict = currentUser && currentUser.role === 'district_admin';
  const isSubdistrict = currentUser && currentUser.role === 'subdistrict_admin';
  const isStaff = currentUser && currentUser.role === 'staff';
  const isLockedRole = isDistrict || isSubdistrict || isStaff;

  document.getElementById('authUserBox').classList.toggle('hidden', !isLoggedIn);
  document.getElementById('authGuestBox').classList.toggle('hidden', isLoggedIn);
  document.getElementById('mobileAuthBtn').textContent = isLoggedIn ? currentUser.username : 'เข้าสู่ระบบ';

  if (isLoggedIn) {
    document.getElementById('authName').textContent = currentUser.full_name;
    const roleLabelMap = {
      super_admin: 'แอดมินจังหวัดลำพูน',
      district_admin: 'แอดมินระดับอำเภอ',
      subdistrict_admin: 'ผู้ดูแล ศกร.ระดับตำบล',
      staff: 'บุคลากร (รายงานตนเอง)'
    };
    document.getElementById('authRoleBadge').textContent = roleLabelMap[currentUser.role] || currentUser.role;
    document.getElementById('authAvatar').textContent = (currentUser.full_name || 'U').charAt(0);

    const sfName = document.getElementById('staff_full_name');
    const sfPos = document.getElementById('staff_position');
    const sfCat = document.getElementById('staff_category');
    const sfUnit = document.getElementById('staff_unit_id');
    const sfSelId = document.getElementById('staff_selected_id');
    if (isStaff) {
      if (sfName) sfName.value = currentUser.full_name || '';
      if (sfPos) sfPos.value = currentUser.position || '';
      if (sfCat && currentUser.staff_category) sfCat.value = currentUser.staff_category;
      if (sfSelId) sfSelId.value = currentUser.staff_id || '';
    } else if (sessionOperator) {
      if (sfName && !sfName.value) sfName.value = sessionOperator.full_name || '';
      if (sfPos && !sfPos.value) sfPos.value = sessionOperator.position || '';
      if (sfCat && sessionOperator.staff_category) sfCat.value = sessionOperator.staff_category;
      if (sfSelId && sessionOperator.staff_id && !sfSelId.value) sfSelId.value = sessionOperator.staff_id;
    }
    if (sfUnit && currentUser.unit_id) {
      sfUnit.value = currentUser.unit_id;
      populateSubdistricts('staff_unit_id', 'staff_subdistrict_id', false);
      const sfSub = document.getElementById('staff_subdistrict_id');
      if (sfSub && currentUser.subdistrict_id) sfSub.value = currentUser.subdistrict_id;
    }

    const opBox = document.getElementById('authOperatorBox');
    if (opBox) {
      const showOp = !isStaff && !!sessionOperator;
      opBox.classList.toggle('hidden', !showOp);
      if (showOp) {
        document.getElementById('authOperatorName').textContent = sessionOperator.full_name || '-';
        document.getElementById('authOperatorPos').textContent = sessionOperator.position || '-';
      }
    }
  }

  // ซ่อนเมนูเปรียบเทียบทั้งจังหวัด/9 หน่วยงาน สำหรับสิทธิ์ที่ล็อกเฉพาะอำเภอ/ตำบล
  const nav9 = document.getElementById('nav-aipass9-info');
  const navDir = document.getElementById('nav-directive');
  const btnDashDir = document.getElementById('btnDashGoDirective');
  const navQuotas = document.getElementById('nav-quotas');
  if (nav9) nav9.classList.toggle('hidden', isLockedRole);
  if (navDir) navDir.classList.toggle('hidden', isLockedRole);
  if (btnDashDir) btnDashDir.classList.toggle('hidden', isLockedRole);
  if (navQuotas) navQuotas.classList.toggle('hidden', isSubdistrict || isStaff);

  // ปิดเมนูจากหน้าแรก (ยังไม่เข้าสู่ระบบ) 4 เมนู: รายงานบุคลากร, รายงานนักศึกษา, แฟ้มผลงาน (A4), จัดการรายชื่อหลักสูตร
  // และแยกเมนูช่องทางส่งรายงานตามประเภทบัญชีเมื่อเข้าสู่ระบบแล้ว:
  // - บัญชีสถานศึกษา (อำเภอ / ศกร.ระดับตำบล): ซ่อนเมนู "รายงานสำหรับบุคลากร"
  // - บัญชีบุคลากร (staff): ซ่อนเมนู "รายงานสำหรับนักศึกษา" และ "รายงานสำหรับประชาชน"
  const isSchoolAccount = isDistrict || isSubdistrict;
  const navFormStaff = getSidebarNavElement('form-staff');
  const navFormStudent = getSidebarNavElement('form-student');
  const navFormPublic = getSidebarNavElement('form-public');
  const navPortfolio = getSidebarNavElement('portfolio');
  const navCourses = getSidebarNavElement('courses');
  if (navFormStaff) navFormStaff.classList.toggle('hidden', !isLoggedIn || isSchoolAccount);
  if (navFormStudent) navFormStudent.classList.toggle('hidden', !isLoggedIn || isStaff);
  if (navFormPublic) navFormPublic.classList.toggle('hidden', isStaff);
  if (navPortfolio) navPortfolio.classList.toggle('hidden', !isLoggedIn);
  if (navCourses) navCourses.classList.toggle('hidden', !isLoggedIn);

  document.getElementById('btnAddTerm').classList.toggle('hidden', !isSuper);
  document.getElementById('btnSaveProvinceQuotas').classList.toggle('hidden', !isSuper);
  document.getElementById('btnAddCourse').classList.toggle('hidden', !isSuper);
  ensureCourseCatalogToolbarButtons();
  const btnImpC = document.getElementById('btnImportCoursesExcel');
  if (btnImpC) btnImpC.classList.toggle('hidden', !isSuper);
  const btnTargets = document.getElementById('btnEditStaffTargets');
  if (btnTargets) btnTargets.classList.toggle('hidden', !isSuper);
  const btnTargetsInfo = document.getElementById('btnEditStaffTargetsInfo');
  if (btnTargetsInfo) btnTargetsInfo.classList.toggle('hidden', !isSuper);
  document.getElementById('btnSaveSubdistrictQuotas').classList.toggle('hidden', !(isSuper || isDistrict));
  document.getElementById('quotaAuthNotice').classList.toggle('hidden', isSuper || isDistrict);
  document.getElementById('verifyAuthNotice').classList.toggle('hidden', isLoggedIn);
  document.getElementById('nav-users').classList.toggle('hidden', !(isSuper || isDistrict));
  const navAB = document.getElementById('nav-audit-backup');
  if (navAB) navAB.classList.toggle('hidden', !isSuper);
  const canManageStudents = !!(isSuper || isDistrict || isSubdistrict);
  const btnStuImp = document.getElementById('btnStudentBulkImport');
  if (btnStuImp) btnStuImp.classList.toggle('hidden', !canManageStudents);
  ensureStudentRolloverButtons();
  const btnRollForm = document.getElementById('btnStudentRolloverTerm');
  if (btnRollForm) btnRollForm.classList.toggle('hidden', !canManageStudents);
  const btnRollInd = document.getElementById('btnIndStudentRolloverTerm');
  if (btnRollInd) btnRollInd.classList.toggle('hidden', !canManageStudents);

  if (allUnits.length) syncScopeControlsToUser();
}

async function openLoginModal() {
  const { value: creds } = await Swal.fire({
    title: 'เข้าสู่ระบบ AiPass ลำพูน',
    html: `
      <div class="text-left space-y-3 text-sm">
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">ชื่อผู้ใช้งาน (Username)</label>
          <input id="swal-username" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="กรอกชื่อผู้ใช้งาน" autocomplete="username">
        </div>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">รหัสผ่าน (Password)</label>
          <input id="swal-password" type="password" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="กรอกรหัสผ่าน" autocomplete="current-password">
        </div>
      </div>
    `,
    confirmButtonText: 'เข้าสู่ระบบ',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const username = document.getElementById('swal-username').value.trim();
      const password = document.getElementById('swal-password').value.trim();
      if (!username || !password) {
        Swal.showValidationMessage('กรุณากรอกชื่อผู้ใช้และรหัสผ่านให้ครบถ้วน');
        return false;
      }
      return { username, password };
    }
  });

  if (!creds) return;
  Swal.fire({ title: 'กำลังตรวจสอบสิทธิ์...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  const { data: user, error } = await db.rpc('rpc_login', {
    p_username: creds.username,
    p_password: creds.password
  });

  if (error || !user || !user.staff_id) {
    Swal.fire({ icon: 'error', title: 'เข้าสู่ระบบไม่สำเร็จ', text: 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง', confirmButtonColor: '#E07A5F' });
    return;
  }

  const issuedToken = user.session_token || '';
  setSessionToken(issuedToken);
  delete user.session_token;
  delete user.password_hash;
  currentUser = user;
  localStorage.setItem('aipass_lpn_user', JSON.stringify(user));
  await writeAuditLog('audit', 'เข้าสู่ระบบ', `ผู้ใช้ ${user.username} เข้าสู่ระบบสำเร็จ`);

  activeScopeSelection = { unitId: '', subdistrictId: '' };
  applyRoleUI();
  syncScopeControlsToUser();
  populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);
  applyFormScopeLocks();
  switchPage('dashboard');

  if (user.must_change_pwd) {
    await Swal.fire({
      icon: 'info',
      title: 'กรุณาเปลี่ยนรหัสผ่านเริ่มต้น',
      text: 'เพื่อความปลอดภัยตามมาตรฐาน PDPA กรุณาตั้งรหัสผ่านใหม่สำหรับการเข้าใช้งานครั้งแรก',
      confirmButtonText: 'ตั้งรหัสผ่านใหม่ทันที',
      confirmButtonColor: '#3D7A68'
    });
    await openChangePasswordModal(true);
  }

  // ปิดการเด้งถามชื่อ-สกุลผู้ใช้งานอัตโนมัติหลังล็อกอิน (เข้าหน้าแดชบอร์ดใช้งานได้ทันที)
  sessionOperator = null;
  localStorage.removeItem('aipass_lpn_operator');
  applyRoleUI();
  if (!user.must_change_pwd) {
    Swal.fire({ icon: 'success', title: `ยินดีต้อนรับ ${user.full_name}`, timer: 1400, showConfirmButton: false });
  }
}

async function promptOperatorIdentity(isAfterLogin = false) {
  if (!currentUser || currentUser.role === 'staff') return;
  let staffList = [];
  try {
    let q = db.from('users_staff')
      .select('staff_id, full_name, position, staff_category, unit_id, subdistrict_id')
      .eq('role', 'staff')
      .eq('is_active', true)
      .order('full_name');
    if (currentUser.role !== 'super_admin' && currentUser.unit_id) {
      q = q.eq('unit_id', currentUser.unit_id);
    }
    const { data } = await q;
    staffList = data || [];
  } catch (e) {}

  const optsHtml = '<option value="">— เลือกชื่อจากฐานข้อมูลบุคลากร (หรือพิมพ์กรอกเองด้านล่าง) —</option>' +
    staffList.map(s => `<option value="${s.staff_id}" data-name="${String(s.full_name || '').replace(/"/g, '&quot;')}" data-pos="${String(s.position || '').replace(/"/g, '&quot;')}" data-cat="${String(s.staff_category || 'พนักงานราชการ').replace(/"/g, '&quot;')}">${s.full_name} (${s.position || 'บุคลากร'})</option>`).join('');

  const curOpName = sessionOperator ? sessionOperator.full_name : '';
  const curOpPos = sessionOperator ? sessionOperator.position : '';

  const { value: opVal } = await Swal.fire({
    title: 'ระบุชื่อ-สกุล และตำแหน่งผู้ใช้งานรอบนี้',
    width: 560,
    html: `
      <div class="text-left text-xs space-y-3">
        <div class="p-3 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C]">
          เข้าสู่ระบบด้วยบัญชีสถานศึกษา: <strong>${currentUser.username}</strong> (${currentUser.full_name})
        </div>
        <div>
          <label class="block font-medium text-gray-600 mb-1">เลือกชื่อจากรายชื่อบุคลากรในสังกัด (${staffList.length} คน)</label>
          <select id="op-staff-pick" class="w-full px-3 py-2 border rounded-xl text-xs bg-white">${optsHtml}</select>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label class="block font-medium text-gray-600 mb-1">ชื่อ-สกุล ผู้ใช้งาน / ผู้บันทึก *</label>
            <input id="op-full-name" class="w-full px-3 py-2 border rounded-xl text-xs" value="${String(curOpName).replace(/"/g, '&quot;')}" placeholder="เช่น นางสาวสมหญิง ใจดี">
          </div>
          <div>
            <label class="block font-medium text-gray-600 mb-1">ตำแหน่ง *</label>
            <input id="op-position" class="w-full px-3 py-2 border rounded-xl text-xs" value="${String(curOpPos).replace(/"/g, '&quot;')}" placeholder="เช่น ครูศูนย์การเรียนรู้">
          </div>
        </div>
        <p class="text-[11px] text-[#6E7B75]">ระบบจะนำชื่อ-สกุลและตำแหน่งนี้ไปแสดงเป็นชื่อผู้บันทึก และใช้รับรองข้อมูลในหน้ารายงาน (สามารถเปลี่ยนชื่อภายหลังได้ตลอด)</p>
      </div>
    `,
    didOpen: () => {
      const sel = document.getElementById('op-staff-pick');
      const inpN = document.getElementById('op-full-name');
      const inpP = document.getElementById('op-position');
      if (sel) {
        sel.addEventListener('change', () => {
          const opt = sel.options[sel.selectedIndex];
          if (opt && opt.value) {
            if (inpN) inpN.value = opt.dataset.name || '';
            if (inpP) inpP.value = opt.dataset.pos || '';
          }
        });
      }
    },
    confirmButtonText: 'ยืนยันชื่อ-สกุล และเริ่มใช้งาน',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: isAfterLogin ? 'ข้ามไปก่อน' : 'ยกเลิก',
    preConfirm: () => {
      const full_name = document.getElementById('op-full-name').value.trim();
      const position = document.getElementById('op-position').value.trim();
      const sel = document.getElementById('op-staff-pick');
      const opt = sel && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
      if (!full_name || !position) {
        Swal.showValidationMessage('กรุณาระบุชื่อ-สกุล และตำแหน่งผู้ใช้งาน');
        return false;
      }
      return {
        staff_id: opt && opt.value ? parseInt(opt.value) : null,
        full_name,
        position,
        staff_category: (opt && opt.dataset.cat) || 'พนักงานราชการ'
      };
    }
  });

  if (opVal) {
    sessionOperator = opVal;
    localStorage.setItem('aipass_lpn_operator', JSON.stringify(opVal));
    await writeAuditLog('audit', 'ระบุผู้ปฏิบัติงานรอบบัญชีสถานศึกษา', `บัญชี ${currentUser.username} ใช้งานโดย ${opVal.full_name} (${opVal.position})`);
    applyRoleUI();
    Swal.fire({ icon: 'success', title: `ยินดีต้อนรับ ${opVal.full_name}`, timer: 1300, showConfirmButton: false });
  }
}

async function openChangePasswordModal(isForced = false) {
  if (!currentUser) return;

  const { value: pwdData } = await Swal.fire({
    title: 'เปลี่ยนรหัสผ่านผู้ใช้งาน',
    html: `
      <div class="text-left space-y-3 text-sm">
        <p class="text-xs text-[#6E7B75] bg-[#FAF8F5] p-2.5 rounded-xl border border-[#EAE4DC]">บัญชี: <strong class="text-[#2C5C4E]">${currentUser.username}</strong> (${currentUser.full_name})</p>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">รหัสผ่านเดิม *</label>
          <input id="cp-old" type="password" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="กรอกรหัสผ่านเดิม">
        </div>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร) *</label>
          <input id="cp-new" type="password" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="ตั้งรหัสผ่านใหม่">
        </div>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">ยืนยันรหัสผ่านใหม่อีกครั้ง *</label>
          <input id="cp-confirm" type="password" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="พิมพ์รหัสผ่านใหม่อีกครั้ง">
        </div>
      </div>
    `,
    confirmButtonText: 'บันทึกรหัสผ่านใหม่',
    confirmButtonColor: '#3D7A68',
    showCancelButton: !isForced,
    cancelButtonText: 'ยกเลิก',
    allowOutsideClick: !isForced,
    preConfirm: () => {
      const oldPwd = document.getElementById('cp-old').value.trim();
      const newPwd = document.getElementById('cp-new').value.trim();
      const confirmPwd = document.getElementById('cp-confirm').value.trim();
      if (!oldPwd || !newPwd || !confirmPwd) {
        Swal.showValidationMessage('กรุณากรอกข้อมูลให้ครบทั้ง 3 ช่อง');
        return false;
      }
      if (newPwd.length < 6) {
        Swal.showValidationMessage('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
        return false;
      }
      if (newPwd !== confirmPwd) {
        Swal.showValidationMessage('รหัสผ่านใหม่และการยืนยันไม่ตรงกัน');
        return false;
      }
      if (newPwd === oldPwd) {
        Swal.showValidationMessage('รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม');
        return false;
      }
      return { oldPwd, newPwd };
    }
  });

  if (!pwdData) return;

  Swal.fire({ title: 'กำลังอัปเดตรหัสผ่าน...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  const { data: rpcRes, error } = await db.rpc('rpc_change_password', {
    p_staff_id: currentUser.staff_id,
    p_old_password: pwdData.oldPwd,
    p_new_password: pwdData.newPwd
  });

  if (error || !rpcRes || !rpcRes.ok) {
    Swal.fire({
      icon: 'error',
      title: 'เปลี่ยนรหัสผ่านไม่สำเร็จ',
      text: (rpcRes && rpcRes.message) || (error && error.message) || 'รหัสผ่านเดิมไม่ถูกต้อง'
    });
    return;
  }

  delete currentUser.password_hash;
  currentUser.must_change_pwd = false;
  localStorage.setItem('aipass_lpn_user', JSON.stringify(currentUser));
  await writeAuditLog('audit', 'เปลี่ยนรหัสผ่าน', `ผู้ใช้ ${currentUser.username} เปลี่ยนรหัสผ่านด้วยตนเองสำเร็จ`);

  Swal.fire({ icon: 'success', title: 'เปลี่ยนรหัสผ่านสำเร็จ!', text: 'กรุณาใช้รหัสผ่านใหม่ในการเข้าสู่ระบบครั้งถัดไป', confirmButtonColor: '#3D7A68' });
}

async function logoutUser() {
  const token = getSessionToken();
  if (token) {
    try { await db.rpc('rpc_logout', { p_session_token: token }); } catch (e) {}
  }
  setSessionToken(null);
  currentUser = null;
  sessionOperator = null;
  localStorage.removeItem('aipass_lpn_user');
  localStorage.removeItem('aipass_lpn_operator');
  activeScopeSelection = { unitId: '', subdistrictId: '' };
  applyRoleUI();
  syncScopeControlsToUser();
  populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);
  applyFormScopeLocks();
  switchPage('dashboard');
  Swal.fire({ icon: 'info', title: 'ออกจากระบบเรียบร้อยแล้ว', timer: 1200, showConfirmButton: false });
}

// ======================== LOAD MASTER DATA ========================
async function loadMasterData() {
  try {
    const { data: terms } = await db.from('academic_terms').select('*').order('term_id', { ascending: false });
    if (terms && terms.length) {
      allTerms = terms;
      const active = terms.find(t => t.is_active) || terms[0];
      activeTermId = active.term_id;
      activeTermCode = active.term_code;
    } else {
      allTerms = [{ term_id: 1, term_code: '2/2569', term_name: 'ภาคเรียนที่ 2 ปีการศึกษา 2569', is_active: true }];
      activeTermId = 1;
      activeTermCode = '2/2569';
    }
    renderGlobalTermSelect();

    const { data: rounds } = await db.from('reporting_rounds').select('*').eq('is_active', true).limit(1);
    if (rounds && rounds.length) activeRoundId = rounds[0].round_id;

    const { data: units } = await db.from('master_units').select('*').order('unit_code');
    if (units) {
      allUnits = units;
      const allUnitHtml = units.map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
      const distOnlyHtml = units.filter(u => u.unit_type === 'district').map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
      document.querySelectorAll('.unit-select').forEach(sel => sel.innerHTML = allUnitHtml);
      document.querySelectorAll('.district-only-select').forEach(sel => sel.innerHTML = distOnlyHtml);
      document.getElementById('quotaDistrictSelect').innerHTML = distOnlyHtml;
      document.getElementById('verifyDistrictSelect').innerHTML = distOnlyHtml;
      const repStaffUnit = document.getElementById('rep-staff-unit');
      const repStuUnit = document.getElementById('rep-student-unit');
      const repPubUnit = document.getElementById('rep-public-unit');
      if (repStaffUnit) repStaffUnit.innerHTML = '<option value="">ทุกหน่วยงาน (9 แห่ง)</option>' + allUnitHtml;
      if (repStuUnit) repStuUnit.innerHTML = '<option value="">ทุกอำเภอ (8 แห่ง)</option>' + distOnlyHtml;
      if (repPubUnit) repPubUnit.innerHTML = '<option value="">ทุกอำเภอ (8 แห่ง)</option>' + distOnlyHtml;
      const ddUnitSel = document.getElementById('dd-unit');
      if (ddUnitSel) ddUnitSel.innerHTML = '<option value="">ทุกหน่วยงาน / สกร.ระดับอำเภอ (9 แห่ง)</option>' + allUnitHtml;
    }

    const { data: subs } = await db.from('master_subdistricts').select('*').order('subdistrict_type', { ascending: false }).order('subdistrict_id');
    if (subs) {
      allSubdistricts = subs;
      populateSubdistricts('staff_unit_id', 'staff_subdistrict_id', false);
      populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);
      populateSubdistricts('public_unit_id', 'public_subdistrict_id', false);
    }

    syncScopeControlsToUser();
    await reloadCoursesMaster();

    const { data: options } = await db.from('master_options').select('*').eq('is_active', true).order('sort_order');
    if (options) {
      const usageHtml = options.filter(o => o.category === 'usage').map(o => `<option value="${o.option_label}">${o.option_label}</option>`).join('');
      const occHtml = options.filter(o => o.category === 'occupation').map(o => `<option value="${o.option_label}">${o.option_label}</option>`).join('');
      document.querySelectorAll('.usage-select').forEach(sel => sel.innerHTML = usageHtml);
      document.querySelectorAll('.occupation-select').forEach(sel => sel.innerHTML = occHtml);
      syncPublicOccupationOtherField(false);
    }
  } catch (err) {
    console.error('Master data error:', err);
  }
}

async function reloadCoursesMaster() {
  const { data: courses } = await db.from('master_courses').select('*').order('course_order');
  if (courses) {
    allCourses = courses;
    document.getElementById('kpi-total-courses').textContent = courses.filter(c => c.is_reportable).length;
    renderMultiCourseList('staff');
    renderMultiCourseList('student');
    renderMultiCourseList('public');
  }
}

function renderGlobalTermSelect() {
  const sel = document.getElementById('globalTermSelect');
  sel.innerHTML = allTerms.map(t => `<option value="${t.term_id}" ${t.term_id === activeTermId ? 'selected' : ''}>${t.term_name}${t.is_active ? ' (ปัจจุบัน)' : ''}</option>`).join('');
  updateTermLabels();
}

function updateTermLabels() {
  document.getElementById('mobileTermBadge').textContent = `ภาคเรียน ${activeTermCode}`;
  document.getElementById('dashTermText').textContent = `ภาคเรียน ${activeTermCode}`;
  document.querySelectorAll('.term-label-inline').forEach(el => el.textContent = activeTermCode);
}

function onGlobalTermChange() {
  const selId = parseInt(document.getElementById('globalTermSelect').value);
  const found = allTerms.find(t => t.term_id === selId);
  if (found) {
    activeTermId = found.term_id;
    activeTermCode = found.term_code;
    updateTermLabels();
    loadDashboardData();
    if (!document.getElementById('page-quotas').classList.contains('hidden')) loadQuotaManagement();
    if (!document.getElementById('page-directive').classList.contains('hidden')) loadDirectivePage();
    if (!document.getElementById('page-verification').classList.contains('hidden')) loadVerificationPage();
    if (!document.getElementById('page-infographic').classList.contains('hidden')) loadInfographicPage();
    if (!document.getElementById('page-aipass9-info').classList.contains('hidden')) loadAiPass9InfoPage();
    if (!document.getElementById('page-individual').classList.contains('hidden')) loadIndividualReportPage();
  }
}

function populateSubdistricts(unitSelectId, subSelectId, allowSpecialForDistrictAdmin) {
  const unitSel = document.getElementById(unitSelectId);
  const subSel = document.getElementById(subSelectId);
  if (!unitSel || !subSel) return;

  const unitId = parseInt(unitSel.value);
  const canSeeSpecial = allowSpecialForDistrictAdmin && currentUser && (currentUser.role === 'super_admin' || (currentUser.role === 'district_admin' && currentUser.unit_id === unitId));

  const filtered = allSubdistricts.filter(s => {
    if (s.unit_id !== unitId) return false;
    if (s.subdistrict_type === 'tambon') return true;
    return canSeeSpecial;
  });

  if (filtered.length === 0) {
    subSel.innerHTML = '<option value="">— ไม่มีตำบลในสังกัด (ระดับจังหวัด) —</option>';
  } else {
    const prefixOpt = unitSelectId !== 'student_unit_id' ? '<option value="">— ไม่ระบุ / ประจำสำนักงาน —</option>' : '';
    subSel.innerHTML = prefixOpt + filtered.map(s => {
      let tag = '';
      if (s.subdistrict_type === 'prison') tag = ' [หน่วยพิเศษ: อำเภอเมืองบันทึก]';
      if (s.subdistrict_type === 'vocational_special') tag = ' [หน่วยพิเศษ: อำเภอลี้บันทึก]';
      return `<option value="${s.subdistrict_id}">${s.subdistrict_name}${tag}</option>`;
    }).join('');
  }
}

// ======================== PAGE 1: DASHBOARD & DUAL-TRACK UNIFIED SCHEMA ========================
let dashSummaryCache = { groups: [], units: [], doleGeminiGroups: [], doleGeminiUnits: [] };
let dashUnifiedRows = { staff: [], student: [], public: [] };
let groupReportCache = { staff: [], student: [], public: [] };

const ISSUE_FLAG_LABELS = {
  email_valid: 'อีเมลใน DOLE LD ถูกต้องและเข้าใช้งานได้จริง',
  no_email_or_pwd: 'ยังไม่มีอีเมล / จำรหัสผ่านอีเมลไม่ได้',
  no_thaid_or_device: 'ยังไม่ได้ยืนยันตัวตนในแอป ThaID / ไม่มีอุปกรณ์รองรับ',
  skipped_need_help: 'เผลอกด "ข้ามขั้นตอนนี้" และต้องการคำแนะนำวิธีกดยินยอมใหม่',
  skipped_under_15: 'กดปุ่ม "ข้ามขั้นตอนนี้" เนื่องจากผู้เรียนอายุต่ำกว่า 15 ปี ไม่ได้รับสิทธิ์สมัคร TH AI Passport',
  foreign_no_thaid: 'เป็นนักศึกษาต่างด้าว / ไม่มีสัญชาติไทย (ใช้รหัส G-Code หรือบัตรเลข 0/6/7 — ไม่ได้รับสิทธิ์สมัคร TH AI Passport และ Google Gemini)',
  privacy_concern_c3: 'กังวลเรื่องการส่งต่อข้อมูลไปต่างประเทศ (ยังไม่กดยินยอมข้อ 3)',
  pub_no_email: 'ไม่มีอีเมลส่วนตัว หรือจำรหัสผ่านอีเมลไม่ได้',
  pub_aipass_verify: 'ติดขั้นตอนการสมัครและยืนยันตัวตนบนเว็บไซต์ aipass.go.th',
  pub_no_device: 'ไม่มีสมาร์ตโฟน / อุปกรณ์ หรืออินเทอร์เน็ตไม่พร้อมใช้งาน',
  pub_score_howto: 'ไม่เข้าใจวิธีการเข้าเรียนหรือการสะสมคะแนนให้ครบ 1,000 คะแนน',
  pub_gemini_claim: 'ยังไม่ทราบขั้นตอนการกดรับสิทธิ์ Google Gemini หลังเก็บคะแนนครบ'
};

const CITIZEN_CHANNEL_LABELS = {
  teacher_support: 'ครู ศกร.ระดับตำบล / สกร.ระดับอำเภอแนะนำ',
  library_center: 'ห้องสมุดประชาชน / ศูนย์การเรียนรู้',
  self_media: 'สมัครและเรียนรู้ด้วยตนเองผ่านสื่อ'
};

function formatScoreShort(num) {
  const n = Number(num || 0);
  if (n >= 1000000) return (n / 1000000).toFixed(2) + ' ล้าน';
  return n.toLocaleString();
}

function getEffectiveDoleStatus(row, groupType) {
  if (groupType === 'public') return 'NOT_APPLICABLE';
  const raw = row?.dole_ld_status || 'not_registered';
  if (raw === 'registered_consented' || raw === 'registered_skipped') return 'registered_new';
  return raw;
}

function getEffectiveDoleConsent(row, groupType) {
  if (groupType === 'public') return 'NOT_APPLICABLE';
  const rawDole = row?.dole_ld_status || 'not_registered';
  if (['not_registered', 'under_15', 'registered_previously', 'registered_gcode_foreign'].includes(rawDole)) return 'NOT_APPLICABLE';
  if (row?.dole_consent_status && row.dole_consent_status !== 'NOT_APPLICABLE') return row.dole_consent_status;
  if (rawDole === 'registered_consented') return 'consented_all_4';
  if (rawDole === 'registered_skipped') return 'skipped';
  return 'unsure';
}

function getEffectiveAipassStatus(row) {
  if (row && row.aipass_status) return row.aipass_status;
  return row && row.aipass_registered ? 'registered' : 'not_registered';
}

function isDoleRegistered(row, groupType) {
  if (groupType === 'public') return false;
  const st = getEffectiveDoleStatus(row, groupType);
  return st === 'registered_new' || st === 'registered_previously' || st === 'registered_gcode_foreign';
}

function getEffectiveGeminiStatus(row, groupType) {
  const aipass = getEffectiveAipassStatus(row);
  if (groupType !== 'public' && aipass === 'via_dole_ld') return 'waiting_aipass_account';
  if (groupType === 'student' && aipass === 'under_15') return 'under_15_ineligible';
  if (groupType === 'student' && aipass === 'foreign_ineligible') return 'foreign_ineligible';
  if (aipass === 'not_registered') return 'not_registered';
  if (groupType === 'public' && aipass === 'account_unverified') return 'not_registered';
  return row?.gemini_ent_status || 'not_registered';
}

function isAipassRegistered(row) {
  const st = getEffectiveAipassStatus(row);
  return st === 'registered' || st === 'account_unverified';
}

function isGeminiActive(status) {
  return status === 'active' || status === 'pending_activation';
}

// มาตรฐานการจัดกลุ่ม 4 สีสถานะ (Status Mapping)
// 1) สีเขียว (green_active)     : AiPASS ยืนยันแล้ว + Gemini ใช้งานจริงแล้ว
// 2) สีแดง (red_action)         : กดข้ามขั้นตอนนี้ / ยังไม่สมัคร DOLE LD (บุคลากร/นศ.) / ยังไม่สมัคร AiPASS
// 3) สีเหลือง (yellow_quick_win): สมัครเดิมยังไม่ยืนยันซ้ำ / ยินยอมไม่ครบ / รอเก็บ 1,000 คะแนน / บัญชีรอยืนยันตัวตน
// 4) สีฟ้า (blue_pipeline)      : ยินยอมครบ 4 ข้อ / รอเปิดบัญชีผ่าน DOLE LD / กดยืนยันรอเปิดสิทธิ์
function classifyRecordStatus4Color(row, groupType) {
  const dole = getEffectiveDoleStatus(row, groupType);
  const consent = getEffectiveDoleConsent(row, groupType);
  const aipass = getEffectiveAipassStatus(row);
  const gem = getEffectiveGeminiStatus(row, groupType);

  // สีเทา (Ineligible — กลุ่มนักศึกษาไม่เข้าเกณฑ์รับสิทธิ์ AiPASS/Gemini: อายุ < 15 ปี หรือ คนต่างด้าว/ไม่มีสัญชาติไทย)
  if (groupType === 'student' && (aipass === 'under_15' || aipass === 'foreign_ineligible' || dole === 'under_15' || dole === 'registered_gcode_foreign')) {
    return 'gray_ineligible';
  }

  // สีเขียว (Active)
  if (aipass === 'registered' && gem === 'active') {
    if (groupType !== 'public' && consent === 'skipped') return 'red_action';
    return 'green_active';
  }

  // สีแดง (Action Required — กลุ่มตกหล่น/กดข้าม/ยังไม่เริ่ม)
  if (groupType !== 'public') {
    if (consent === 'skipped' || dole === 'not_registered') return 'red_action';
  }
  if (aipass === 'not_registered') return 'red_action';

  // สีเหลือง (Quick Win — กลุ่มเร่งรัดได้ทันที)
  if (groupType !== 'public') {
    if (consent === 'consented_partial' || consent === 'unsure') return 'yellow_quick_win';
    if (gem === 'collecting_points') return 'yellow_quick_win';
  } else {
    if (aipass === 'account_unverified' || gem === 'collecting_points') return 'yellow_quick_win';
  }

  // สีฟ้า (In Pipeline — รอยืนยัน/รอระบบจัดสรร)
  if (dole === 'registered_previously' || consent === 'consented_all_4' || aipass === 'via_dole_ld' || gem === 'pending_activation') {
    return 'blue_pipeline';
  }

  return 'red_action';
}

function getTierBadgeHtml(tier) {
  const map = {
    green_active: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#EEFAF5] text-[#1B4E3C] border border-[#BFE8D6] whitespace-nowrap">ใช้งานครบแล้ว</span>',
    blue_pipeline: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F0F7FF] text-[#1E436B] border border-[#C7E0FF] whitespace-nowrap">รอเปิดบัญชี/สิทธิ์</span>',
    yellow_quick_win: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FFF9EB] text-[#754D08] border border-[#F8DF9D] whitespace-nowrap">กำลังดำเนินการ</span>',
    red_action: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FFF2EE] text-[#7A3525] border border-[#F8C8BB] whitespace-nowrap">ยังไม่ดำเนินการ/กดข้าม</span>',
    gray_ineligible: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F1F5F9] text-[#475569] border border-[#CBD5E1] whitespace-nowrap">ไม่เข้าเกณฑ์รับสิทธิ์</span>'
  };
  return map[tier] || map.red_action;
}

function getTierTextThai(tier) {
  const map = {
    green_active: 'ใช้งานครบทั้งระบบแล้ว',
    blue_pipeline: 'รอเปิดบัญชี / รอเปิดสิทธิ์',
    yellow_quick_win: 'กำลังดำเนินการ (เร่งรัดได้)',
    red_action: 'ยังไม่ดำเนินการ / กดข้ามขั้นตอนนี้',
    gray_ineligible: 'ไม่เข้าเกณฑ์รับสิทธิ์ (อายุต่ำกว่า 15 ปี / คนต่างด้าว)'
  };
  return map[tier] || '-';
}

function parseJsonArrayField(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim().startsWith('[')) {
    try { const arr = JSON.parse(val); return Array.isArray(arr) ? arr : []; } catch (e) { return []; }
  }
  return [];
}

function calcGroupUnifiedStats(rows, groupType) {
  const stats = {
    total: rows.length,
    doleReg: 0,
    dolePrev: 0,
    doleNew: 0,
    doleGcode: 0,
    doleConsented4: 0,
    doleReady: 0,
    dolePartial: 0,
    doleSkipped: 0,
    doleUnsure: 0,
    aipassVerified: 0,
    aipassViaDole: 0,
    aipassUnverified: 0,
    aipassIneligible: 0,
    aipassNotReg: 0,
    aipassAnyReg: 0,
    gemActive: 0,
    gemPending: 0,
    gemCollecting: 0,
    gemWaitingAccount: 0,
    gemIneligible: 0,
    gemNotReg: 0,
    gemYes: 0,
    score1000Plus: 0,
    readyToClaim1000: 0,
    tierGreen: 0,
    tierBlue: 0,
    tierYellow: 0,
    tierRed: 0,
    tierGray: 0
  };

  rows.forEach(r => {
    const dole = getEffectiveDoleStatus(r, groupType);
    const consent = getEffectiveDoleConsent(r, groupType);
    const aipass = getEffectiveAipassStatus(r);
    const gem = getEffectiveGeminiStatus(r, groupType);
    const score = Number(r.aipass_score || 0);
    const tier = classifyRecordStatus4Color(r, groupType);

    if (groupType !== 'public') {
      if (dole === 'registered_new') { stats.doleReg++; stats.doleNew++; }
      else if (dole === 'registered_previously') { stats.doleReg++; stats.dolePrev++; stats.doleReady++; }
      else if (dole === 'registered_gcode_foreign') { stats.doleReg++; stats.doleGcode++; stats.doleReady++; }

      if (consent === 'consented_all_4') { stats.doleConsented4++; stats.doleReady++; }
      else if (consent === 'consented_partial') stats.dolePartial++;
      else if (consent === 'skipped') stats.doleSkipped++;
      else if (consent === 'unsure') stats.doleUnsure++;
    }

    if (aipass === 'registered') { stats.aipassVerified++; stats.aipassAnyReg++; }
    else if (aipass === 'via_dole_ld') { stats.aipassViaDole++; stats.aipassAnyReg++; }
    else if (aipass === 'account_unverified') { stats.aipassUnverified++; }
    else if (aipass === 'under_15' || aipass === 'foreign_ineligible') { stats.aipassIneligible++; }
    else { stats.aipassNotReg++; }

    if (gem === 'active') { stats.gemActive++; stats.gemYes++; }
    else if (gem === 'pending_activation') { stats.gemPending++; stats.gemYes++; }
    else if (gem === 'collecting_points') stats.gemCollecting++;
    else if (gem === 'waiting_aipass_account') stats.gemWaitingAccount++;
    else if (gem === 'under_15_ineligible' || gem === 'foreign_ineligible') stats.gemIneligible++;
    else stats.gemNotReg++;

    if (aipass === 'registered' && !['waiting_aipass_account', 'under_15_ineligible', 'foreign_ineligible'].includes(gem)) {
      if (score >= 1000 || gem === 'pending_activation' || gem === 'active') stats.score1000Plus++;
      if (score >= 1000 && (gem === 'collecting_points' || gem === 'not_registered')) stats.readyToClaim1000++;
    }

    if (tier === 'green_active') stats.tierGreen++;
    else if (tier === 'blue_pipeline') stats.tierBlue++;
    else if (tier === 'yellow_quick_win') stats.tierYellow++;
    else if (tier === 'gray_ineligible') stats.tierGray++;
    else stats.tierRed++;
  });
  return stats;
}

function switchDashScope(scope) {
  document.getElementById('dash-panel-overview').classList.toggle('hidden', scope !== 'overview');
  document.getElementById('dash-panel-units').classList.toggle('hidden', scope !== 'units');
  document.getElementById('dscope-overview').classList.toggle('active', scope === 'overview');
  document.getElementById('dscope-units').classList.toggle('active', scope === 'units');
}

async function saveDashboardAsImage() {
  const area = document.getElementById('dashboardCaptureArea');
  if (!area || typeof html2canvas === 'undefined') {
    Swal.fire('ไม่สามารถบันทึกภาพได้', 'กรุณารีเฟรชหน้าเว็บแล้วลองใหม่อีกครั้ง', 'warning');
    return;
  }
  Swal.fire({ title: 'กำลังสร้างไฟล์รูปภาพ...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const canvas = await html2canvas(area, { scale: 2, backgroundColor: '#FAF8F5', useCORS: true });
    const link = document.createElement('a');
    link.download = `สรุปยอด_AiPass_${getActiveDashboardScope().shortSlug}_${activeTermCode.replace('/', '-')}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    Swal.close();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'บันทึกรูปภาพไม่สำเร็จ', text: err.message });
  }
}

async function saveInfographicAsImage() {
  const area = document.getElementById('infographicCaptureArea');
  if (!area || typeof html2canvas === 'undefined') {
    Swal.fire('ไม่สามารถบันทึกภาพได้', 'กรุณารีเฟรชหน้าเว็บแล้วลองใหม่อีกครั้ง', 'warning');
    return;
  }
  Swal.fire({ title: 'กำลังสร้างไฟล์อินโฟกราฟิก (ความละเอียดสูง)...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const canvas = await html2canvas(area, { scale: 2, backgroundColor: '#FAF8F5', useCORS: true });
    const link = document.createElement('a');
    link.download = `Infographic_AiPass_${getActiveDashboardScope().shortSlug}_${activeTermCode.replace('/', '-')}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    Swal.close();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'บันทึกรูปภาพไม่สำเร็จ', text: err.message });
  }
}

function exportDashboardSummaryExcel() {
  const wb = XLSX.utils.book_new();
  if (dashSummaryCache.groups.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dashSummaryCache.groups), 'สรุปแยก3กลุ่ม');
  }
  if (dashSummaryCache.doleGeminiGroups.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dashSummaryCache.doleGeminiGroups), 'สถานะ_4สี_DOLE_Gemini');
  }
  if (dashSummaryCache.units.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dashSummaryCache.units), 'เปรียบเทียบ9หน่วยงาน');
  }
  XLSX.writeFile(wb, `สรุปยอดผลการรายงาน_AiPass_${getActiveDashboardScope().shortSlug}_${activeTermCode.replace('/', '-')}.xlsx`);
}

function exportDoleGeminiReportExcel() {
  const wb = XLSX.utils.book_new();
  if (dashSummaryCache.doleGeminiGroups.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dashSummaryCache.doleGeminiGroups), 'สรุป4สีแยก3กลุ่ม');
  }
  if (dashSummaryCache.doleGeminiUnits.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dashSummaryCache.doleGeminiUnits), 'ActionList_9หน่วยงาน');
  }
  XLSX.writeFile(wb, `รายงานสถานะ_DOLE_LD_AiPass_Gemini_${getActiveDashboardScope().shortSlug}_${activeTermCode.replace('/', '-')}.xlsx`);
}

// =====================================================================
// MODULAR EXECUTIVE REPORT ENGINE (window.REPORT_ENGINE)
// ชั้นข้อมูลกลางสำหรับแตกยอด / สร้างแดชบอร์ดเฉพาะกิจตามการสั่งการผู้บริหารในอนาคต
// ใช้งานได้ทันที:
//   - REPORT_ENGINE.query({ unitId, subdistrictId, groupType, educationLevel, tier, minScore, maxScore, search, ... })
//   - REPORT_ENGINE.groupBy(records, 'subdistrict' | 'unit' | 'educationLevel' | 'tier' | 'groupType')
//   - REPORT_ENGINE.summarize(records)
//   - REPORT_ENGINE.registerPreset(key, { label, filter })
//   - REPORT_ENGINE.exportExcel(records, sheetName, fileName)
// =====================================================================
const REPORT_ENGINE = {
  records: [],
  presets: {
    followup_all: {
      label: 'กลุ่มต้องติดตามทั้งหมด',
      tierSelect: 'need_followup',
      filter: (r) => r.tier === 'yellow_quick_win' || r.tier === 'red_action'
    },
    ready_1000: {
      label: 'คะแนนครบ 1,000 พร้อมกดรับสิทธิ์ทันที',
      tierSelect: '',
      filter: (r) => r.aipassStatus === 'registered' && r.score >= 1000 && ['collecting_points', 'not_registered'].includes(r.geminiStatus)
    },
    near_1000: {
      label: 'ใกล้ครบ 1,000 คะแนน (500–999 คะแนน)',
      tierSelect: '',
      filter: (r) => r.aipassStatus === 'registered' && r.score >= 500 && r.score < 1000 && !['active', 'pending_activation'].includes(r.geminiStatus)
    },
    dole_skipped: {
      label: 'เผลอกด "ข้ามขั้นตอนนี้" บน DOLE LD',
      tierSelect: '',
      filter: (r) => r.groupType !== 'public' && r.doleConsent === 'skipped'
    },
    waiting_aipass: {
      label: 'รอเปิดบัญชี TH AI Passport',
      tierSelect: '',
      filter: (r) => r.aipassStatus === 'via_dole_ld' || r.aipassStatus === 'account_unverified'
    },
    ineligible_students: {
      label: 'นักศึกษาไม่เข้าเกณฑ์ (<15 ปี / คนต่างด้าว)',
      tierSelect: 'gray_ineligible',
      filter: (r) => r.tier === 'gray_ineligible'
    },
    all_records: {
      label: 'รายชื่อทั้งหมด',
      tierSelect: '',
      filter: () => true
    }
  },

  registerPreset(key, presetDef) {
    this.presets[key] = presetDef;
  },

  computeNextAction(row, groupType) {
    const dole = getEffectiveDoleStatus(row, groupType);
    const consent = getEffectiveDoleConsent(row, groupType);
    const aipass = getEffectiveAipassStatus(row);
    const gem = getEffectiveGeminiStatus(row, groupType);
    const score = Number(row.aipass_score || 0);
    const missing = parseJsonArrayField(row.dole_missing_consents);

    if (groupType === 'student' && (aipass === 'foreign_ineligible' || dole === 'registered_gcode_foreign')) {
      return dole === 'registered_gcode_foreign'
        ? 'นักศึกษาต่างด้าว (มีรหัส G-Code ใน DOLE LD แล้ว) ไม่เข้าเกณฑ์รับสิทธิ์ AiPASS/Gemini'
        : 'นักศึกษาต่างด้าว — ติดต่อครู ศกร.ระดับตำบล เพื่อออกรหัส G-Code เข้า DOLE LD (ไม่ได้รับสิทธิ์ AiPASS/Gemini)';
    }
    if (groupType === 'student' && (aipass === 'under_15' || dole === 'under_15')) {
      return 'ผู้เรียนอายุต่ำกว่า 15 ปี ไม่เข้าเกณฑ์รับสิทธิ์ AiPASS/Gemini (อายุ 7–14 ปี ยืนยันตัวตน DOLE LD ผ่าน ThaID ได้)';
    }
    if (groupType !== 'public' && consent === 'skipped') {
      return 'เผลอกด "ข้ามขั้นตอนนี้" — ให้ล็อกอิน DOLE LD ด้วย ThaID เพื่อกดยินยอมใหม่ให้ครบ 4 ข้อ';
    }
    if (groupType !== 'public' && dole === 'not_registered') {
      return 'ยังไม่ได้สมัคร DOLE LD — แนะนำให้เข้า learnerdata.dole.go.th ด้วยแอป ThaID และยินยอมครบ 4 ข้อ';
    }
    if (groupType !== 'public' && consent === 'consented_partial') {
      const mTxt = missing.length ? `ข้อ ${missing.join(', ')}` : 'บางข้อ';
      return `กดยินยอมไม่ครบ 4 ข้อ (ขาด${mTxt}) — ให้ล็อกอิน DOLE LD กดยินยอมเพิ่มเติม`;
    }
    if (groupType !== 'public' && consent === 'unsure') {
      return 'ยังไม่แน่ใจสถานะยินยอม — ให้ล็อกอิน DOLE LD ตรวจสอบว่ากดยินยอมครบ 4 ข้อแล้วหรือไม่';
    }
    if (aipass === 'not_registered') {
      return 'ยังไม่ได้สมัคร TH AI Passport — แนะนำให้เปิดบัญชีที่ aipass.go.th';
    }
    if (aipass === 'via_dole_ld') {
      return 'รอเปิดบัญชีเข้าใช้งาน TH AI Passport (aipass.go.th) ก่อนเริ่มสะสมคะแนนครบ 1,000';
    }
    if (aipass === 'account_unverified') {
      return 'สมัครบัญชีแล้วแต่ยังไม่ยืนยันตัวตน — ให้ยืนยันตัวตนผ่านทางรัฐหรือ ThaID บน aipass.go.th';
    }
    if (gem === 'active') {
      return 'เรียบร้อยครบทุกขั้นตอน (ใช้งาน Gemini Enterprise แล้ว)';
    }
    if (gem === 'pending_activation') {
      return 'กดยืนยันรับสิทธิ์แล้ว — ติดตามการเข้าใช้งานครั้งแรกใน Google Gemini';
    }
    if (score >= 1000) {
      return 'คะแนนครบ 1,000 แล้ว! ให้เข้าหน้าโปรไฟล์บน aipass.go.th เพื่อกดรับสิทธิ์ Gemini ทันที';
    }
    if (gem === 'collecting_points' || gem === 'not_registered') {
      const rem = Math.max(0, 1000 - score);
      return `กำลังเก็บคะแนน (ขาดอีก ${rem.toLocaleString()} คะแนน จะครบ 1,000 คะแนนเพื่อกดรับสิทธิ์ Gemini)`;
    }
    return 'ตรวจสอบสถานะเพิ่มเติม';
  },

  buildUnifiedRecords(staffRows, studentRows, publicRows, unitsList, subsList) {
    const unitMap = {};
    (unitsList || []).forEach(u => { unitMap[u.unit_id] = u; });
    const subMap = {};
    (subsList || []).forEach(s => { subMap[s.subdistrict_id] = s; });

    const normalize = (row, groupType) => {
      const u = unitMap[row.unit_id];
      const s = subMap[row.subdistrict_id];
      const doleStatus = getEffectiveDoleStatus(row, groupType);
      const doleConsent = getEffectiveDoleConsent(row, groupType);
      const aipassStatus = getEffectiveAipassStatus(row);
      const geminiStatus = getEffectiveGeminiStatus(row, groupType);
      const tier = classifyRecordStatus4Color(row, groupType);
      const score = Number(row.aipass_score || 0);
      const lessons = Number(row.aipass_lessons || 0);
      const groupLabelMap = { staff: 'บุคลากร', student: 'นักศึกษา', public: 'ประชาชนทั่วไป' };

      let subInfo = '';
      if (groupType === 'staff') subInfo = `${row.position || '-'} · ${row.staff_category || '-'}`;
      else if (groupType === 'student') subInfo = `ระดับ${row.education_level || '-'}`;
      else subInfo = `${row.gender || '-'} · ${row.age || '-'} ปี · ${row.occupation_other || row.occupation_type || '-'}`;

      return {
        id: `${groupType}_${row.staff_id || row.student_id || row.public_id || Math.random()}`,
        groupType,
        groupLabel: groupLabelMap[groupType],
        fullName: row.full_name || 'ผู้ไม่ประสงค์ออกนาม',
        subInfo,
        position: row.position || '',
        staffCategory: row.staff_category || '',
        educationLevel: row.education_level || '',
        occupation: row.occupation_other || row.occupation_type || '',
        unitId: row.unit_id || null,
        unitCode: u ? u.unit_code : '',
        unitName: u ? u.unit_name : 'ไม่ระบุหน่วยงาน',
        subdistrictId: row.subdistrict_id || null,
        subdistrictName: s ? s.subdistrict_name : (u && u.unit_type === 'province' ? 'สำนักงานจังหวัดลำพูน' : 'ไม่ระบุ ศกร.ระดับตำบล'),
        tier,
        tierLabel: getTierTextThai(tier),
        isEligible: tier !== 'gray_ineligible',
        doleStatus,
        doleConsent,
        doleMissing: parseJsonArrayField(row.dole_missing_consents),
        aipassStatus,
        geminiStatus,
        score,
        lessons,
        citizenChannel: row.citizen_channel || '',
        issueFlags: parseJsonArrayField(row.issue_flags),
        nextActionText: this.computeNextAction(row, groupType),
        raw: row
      };
    };

    this.records = [
      ...(staffRows || []).map(r => normalize(r, 'staff')),
      ...(studentRows || []).map(r => normalize(r, 'student')),
      ...(publicRows || []).map(r => normalize(r, 'public'))
    ];
    return this.records;
  },

  query(filters = {}) {
    const f = filters || {};
    return this.records.filter(r => {
      if (f.unitId && String(r.unitId) !== String(f.unitId)) return false;
      if (f.subdistrictId) {
        if (f.subdistrictId === '__none__') {
          if (r.subdistrictId) return false;
        } else if (String(r.subdistrictId) !== String(f.subdistrictId)) {
          return false;
        }
      }
      if (f.groupType && f.groupType !== 'all' && r.groupType !== f.groupType) return false;
      if (f.educationLevel && r.educationLevel !== f.educationLevel) return false;
      if (f.staffCategory && r.staffCategory !== f.staffCategory) return false;
      if (f.tier) {
        if (f.tier === 'need_followup') {
          if (r.tier !== 'yellow_quick_win' && r.tier !== 'red_action') return false;
        } else if (r.tier !== f.tier) {
          return false;
        }
      }
      if (Array.isArray(f.tiers) && f.tiers.length && !f.tiers.includes(r.tier)) return false;
      if (f.doleStatus && r.doleStatus !== f.doleStatus) return false;
      if (f.doleConsent && r.doleConsent !== f.doleConsent) return false;
      if (f.aipassStatus && r.aipassStatus !== f.aipassStatus) return false;
      if (f.geminiStatus && r.geminiStatus !== f.geminiStatus) return false;
      if (typeof f.minScore === 'number' && r.score < f.minScore) return false;
      if (typeof f.maxScore === 'number' && r.score > f.maxScore) return false;
      if (f.onlyEligible && !r.isEligible) return false;
      if (f.issueFlag && !r.issueFlags.includes(f.issueFlag)) return false;
      if (typeof f.customFilter === 'function' && !f.customFilter(r)) return false;
      if (f.search) {
        const kw = f.search.toLowerCase().trim();
        const hay = `${r.fullName} ${r.subInfo} ${r.unitName} ${r.subdistrictName} ${r.nextActionText}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  },

  groupBy(records, dimension) {
    const map = {};
    (records || []).forEach(r => {
      let key = '', label = '';
      if (dimension === 'subdistrict') {
        key = r.subdistrictId ? String(r.subdistrictId) : '__none__';
        label = r.subdistrictName;
      } else if (dimension === 'unit') {
        key = r.unitId ? String(r.unitId) : '__none__';
        label = r.unitName;
      } else if (dimension === 'educationLevel') {
        key = r.educationLevel || 'ไม่ระบุระดับชั้น';
        label = key;
      } else if (dimension === 'groupType') {
        key = r.groupType;
        label = r.groupLabel;
      } else {
        key = String(r[dimension] || 'ไม่ระบุ');
        label = key;
      }
      if (!map[key]) map[key] = { key, label, count: 0, records: [] };
      map[key].count++;
      map[key].records.push(r);
    });
    return Object.values(map).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'th'));
  },

  summarize(records) {
    const list = records || [];
    const total = list.length;
    const byTier = { green_active: 0, blue_pipeline: 0, yellow_quick_win: 0, red_action: 0, gray_ineligible: 0 };
    let scoreSum = 0, lessonsSum = 0;
    list.forEach(r => {
      if (byTier[r.tier] !== undefined) byTier[r.tier]++;
      scoreSum += r.score;
      lessonsSum += r.lessons;
    });
    return {
      total,
      eligible: total - byTier.gray_ineligible,
      byTier,
      followupCount: byTier.yellow_quick_win + byTier.red_action,
      scoreSum,
      lessonsSum
    };
  },

  exportExcel(records, sheetName = 'รายชื่อติดตาม', fileName = 'รายชื่อติดตาม_AiPass_ลำพูน.xlsx') {
    if (!records || !records.length) {
      Swal.fire('ไม่พบรายชื่อ', 'ไม่มีข้อมูลที่ตรงกับเงื่อนไขสำหรับส่งออก Excel', 'info');
      return;
    }
    const rows = records.map((r, i) => ({
      'ลำดับ': i + 1,
      'ชื่อ-สกุล / ชื่ออ้างอิง': r.fullName,
      'กลุ่มเป้าหมาย': r.groupLabel,
      'ตำแหน่ง / ระดับชั้น / อาชีพ': r.subInfo,
      'หน่วยงาน / สกร.ระดับอำเภอ': r.unitName,
      'ศกร.ระดับตำบล / หน่วยย่อย': r.subdistrictName,
      'สถานะปัจจุบัน': r.tierLabel,
      'การสมัคร DOLE LD': getStatusTextThai('dole', r.doleStatus, r.groupType),
      'สถานะยินยอม 4 ข้อ DOLE LD': r.groupType === 'public' ? 'ไม่เข้าข่าย (เส้นทางตรง AiPASS)' : getStatusTextThai('consent', r.doleConsent, r.groupType),
      'สถานะ TH AI Passport': getStatusTextThai('aipass', r.aipassStatus, r.groupType),
      'สถานะ Google Gemini Enterprise': getStatusTextThai('gemini', r.geminiStatus, r.groupType),
      'คะแนนสะสม': r.score,
      'จำนวนบทเรียน': r.lessons,
      'สิ่งที่ต้องติดตาม / แนวทางดำเนินการ': r.nextActionText
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 7 }, { wch: 28 }, { wch: 14 }, { wch: 24 }, { wch: 26 },
      { wch: 22 }, { wch: 26 }, { wch: 30 }, { wch: 26 }, { wch: 28 },
      { wch: 30 }, { wch: 12 }, { wch: 12 }, { wch: 46 }
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
    XLSX.writeFile(wb, fileName);
  }
};
window.REPORT_ENGINE = REPORT_ENGINE;

// State สำหรับส่วนเจาะลึกรายชื่อบนแดชบอร์ด
let dashDrilldownState = {
  presetKey: 'followup_all',
  limit: 50,
  lastFiltered: []
};

function onDashTierGroupFilterChange() {
  renderDashboard4ColorTiers();
  const grpVal = document.getElementById('dashTierGroupFilter')?.value || 'all';
  const ddGrp = document.getElementById('dd-group');
  if (ddGrp) ddGrp.value = grpVal;
  renderDashDrilldown();
}

function openDashDrilldown(opts = {}) {
  const scope = getActiveDashboardScope();
  const unitSel = document.getElementById('dd-unit');
  const subSel = document.getElementById('dd-subdistrict');
  const grpSel = document.getElementById('dd-group');
  const lvlSel = document.getElementById('dd-level');
  const tierSel = document.getElementById('dd-tier');
  const searchEl = document.getElementById('dd-search');

  dashDrilldownState.presetKey = opts.presetKey || null;
  dashDrilldownState.limit = 50;

  const targetUnit = !scope.canSelectUnit
    ? (scope.lockedUnitId || '')
    : (opts.unitId !== undefined && opts.unitId !== null ? String(opts.unitId) : (scope.unitId || ''));
  if (unitSel) unitSel.value = targetUnit;
  populateDashDrilldownSubdistricts();
  const targetSub = !scope.canSelectSub
    ? (scope.lockedSubId || '')
    : (opts.subdistrictId ? String(opts.subdistrictId) : (scope.subdistrictId || ''));
  if (subSel) subSel.value = targetSub;
  if (grpSel) {
    const topGrp = document.getElementById('dashTierGroupFilter')?.value || 'all';
    grpSel.value = opts.groupType !== undefined ? opts.groupType : topGrp;
  }
  if (lvlSel) lvlSel.value = opts.educationLevel || '';
  if (tierSel) tierSel.value = opts.tier !== undefined ? opts.tier : '';
  if (searchEl) searchEl.value = opts.search || '';

  updateExecutivePresetHighlight();
  renderDashDrilldown();

  const panel = document.getElementById('dash-drilldown-panel');
  if (panel) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    panel.classList.add('ring-2', 'ring-[#3D7A68]');
    setTimeout(() => panel.classList.remove('ring-2', 'ring-[#3D7A68]'), 1400);
  }
}

function populateDashDrilldownSubdistricts() {
  const unitVal = document.getElementById('dd-unit')?.value || '';
  const subSel = document.getElementById('dd-subdistrict');
  if (!subSel) return;
  if (!unitVal) {
    subSel.innerHTML = '<option value="">ทุก ศกร.ระดับตำบล (เลือกอำเภอก่อนเพื่อกรองรายตำบล)</option>';
    return;
  }
  const subs = allSubdistricts.filter(s => String(s.unit_id) === String(unitVal));
  if (!subs.length) {
    subSel.innerHTML = '<option value="">สำนักงานจังหวัด (ไม่มีตำบลในสังกัด)</option>';
    return;
  }
  subSel.innerHTML = '<option value="">ทุก ศกร.ระดับตำบลในอำเภอนี้</option>' +
    subs.map(s => `<option value="${s.subdistrict_id}">${s.subdistrict_name}</option>`).join('') +
    '<option value="__none__">ไม่ระบุ ศกร.ระดับตำบล</option>';
}

function onDashDrilldownUnitChange() {
  dashDrilldownState.limit = 50;
  populateDashDrilldownSubdistricts();
  renderDashDrilldown();
}

function onDashDrilldownManualFilter() {
  dashDrilldownState.presetKey = null;
  dashDrilldownState.limit = 50;
  updateExecutivePresetHighlight();
  renderDashDrilldown();
}

function applyExecutivePreset(presetKey) {
  const preset = REPORT_ENGINE.presets[presetKey];
  if (!preset) return;
  dashDrilldownState.presetKey = presetKey;
  dashDrilldownState.limit = 50;
  const tierSel = document.getElementById('dd-tier');
  if (tierSel) tierSel.value = preset.tierSelect || '';
  updateExecutivePresetHighlight();
  renderDashDrilldown();
}

function updateExecutivePresetHighlight() {
  Object.keys(REPORT_ENGINE.presets).forEach(k => {
    const btn = document.getElementById(`preset-${k}`);
    if (!btn) return;
    const isAct = dashDrilldownState.presetKey === k;
    btn.classList.toggle('bg-[#2C5C4E]', isAct);
    btn.classList.toggle('text-white', isAct);
    btn.classList.toggle('border-[#2C5C4E]', isAct);
    btn.classList.toggle('bg-white', !isAct);
    btn.classList.toggle('text-[#4A5550]', !isAct);
    btn.classList.toggle('border-[#EAE4DC]', !isAct);
  });
}

function resetDashDrilldownFilters() {
  const scope = getActiveDashboardScope();
  dashDrilldownState.presetKey = 'all_records';
  dashDrilldownState.limit = 50;
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('dd-unit', scope.canSelectUnit ? (scope.unitId || '') : (scope.lockedUnitId || ''));
  populateDashDrilldownSubdistricts();
  setVal('dd-subdistrict', scope.canSelectSub ? (scope.subdistrictId || '') : (scope.lockedSubId || ''));
  setVal('dd-group', 'all');
  setVal('dd-level', '');
  setVal('dd-tier', '');
  setVal('dd-search', '');
  updateExecutivePresetHighlight();
  renderDashDrilldown();
}

function selectDashDrilldownChip(dim, keyVal) {
  const scope = getActiveDashboardScope();
  dashDrilldownState.limit = 50;
  if (dim === 'unit') {
    if (!scope.canSelectUnit) return;
    const uEl = document.getElementById('dd-unit');
    if (uEl) {
      uEl.value = keyVal === '__all__' ? '' : keyVal;
      populateDashDrilldownSubdistricts();
    }
  } else {
    if (!scope.canSelectSub) return;
    const sEl = document.getElementById('dd-subdistrict');
    if (sEl) sEl.value = keyVal === '__all__' ? '' : keyVal;
  }
  renderDashDrilldown();
}

function loadMoreDashDrilldown(addCount) {
  dashDrilldownState.limit += addCount;
  renderDashDrilldown();
}

function renderDashDrilldown() {
  const unitId = document.getElementById('dd-unit')?.value || '';
  const subdistrictId = document.getElementById('dd-subdistrict')?.value || '';
  const groupType = document.getElementById('dd-group')?.value || 'all';
  const educationLevel = document.getElementById('dd-level')?.value || '';
  const tier = document.getElementById('dd-tier')?.value || '';
  const search = document.getElementById('dd-search')?.value || '';
  const preset = dashDrilldownState.presetKey ? REPORT_ENGINE.presets[dashDrilldownState.presetKey] : null;

  const baseFilters = {
    unitId: unitId || null,
    groupType,
    educationLevel: educationLevel || null,
    tier: preset ? null : (tier || null),
    customFilter: preset ? preset.filter : null,
    search
  };

  // รายการก่อนกรองตำบล เพื่อใช้สร้างป้ายสรุปยอดแยกราย ศกร.ระดับตำบล (หรือรายอำเภอ)
  const beforeTambonList = REPORT_ENGINE.query(baseFilters);
  const finalList = subdistrictId
    ? REPORT_ENGINE.query({ ...baseFilters, subdistrictId })
    : beforeTambonList;

  dashDrilldownState.lastFiltered = finalList;

  const titleEl = document.getElementById('dd-summary-title');
  const hintEl = document.getElementById('dd-summary-hint');
  const chipsEl = document.getElementById('dd-tambon-chips');
  const tbody = document.getElementById('dd-table-body');
  const pagBar = document.getElementById('dd-pagination-bar');
  const showInfo = document.getElementById('dd-showing-info');

  const unitObj = allUnits.find(u => String(u.unit_id) === String(unitId));
  const scopeTxt = unitObj ? unitObj.unit_name : 'ทั้งจังหวัดลำพูน (9 หน่วยงาน)';
  const modeTxt = preset ? preset.label : (tier === 'need_followup' ? 'กลุ่มต้องติดตามทั้งหมด' : (tier ? getTierTextThai(tier) : 'ทุกสถานะ'));

  if (titleEl) {
    titleEl.textContent = `พบรายชื่อ ${finalList.length.toLocaleString()} คน · พื้นที่: ${scopeTxt} · เงื่อนไข: ${modeTxt}`;
  }

  // สร้างป้ายสรุปยอดแยกตาม ศกร.ระดับตำบล (เมื่อเลือกอำเภอ) หรือแยกตาม สกร.ระดับอำเภอ (เมื่อดูภาพรวมจังหวัด)
  if (chipsEl) {
    const dim = unitId ? 'subdistrict' : 'unit';
    const grouped = REPORT_ENGINE.groupBy(beforeTambonList, dim);
    const selectedKey = unitId ? (subdistrictId || '__all__') : (unitId || '__all__');
    if (hintEl) {
      hintEl.textContent = unitId
        ? 'ยอดแยกตาม ศกร.ระดับตำบล ในอำเภอนี้ (คลิกที่ป้ายชื่อตำบลเพื่อกรองดูรายชื่อเฉพาะตำบลนั้น)'
        : 'ยอดแยกตาม สกร.ระดับอำเภอ / หน่วยงาน (คลิกที่ป้ายชื่ออำเภอเพื่อเจาะลึกต่อถึงระดับ ศกร.ระดับตำบล)';
    }
    if (!grouped.length) {
      chipsEl.innerHTML = '<span class="text-[#6E7B75] text-[11px]">ไม่พบรายชื่อในเงื่อนไขที่เลือก</span>';
    } else {
      const allActive = selectedKey === '__all__';
      const allChip = `<button type="button" onclick="selectDashDrilldownChip('${dim}', '__all__')" class="px-3 py-1 rounded-full text-[11px] font-semibold border transition ${allActive ? 'bg-[#2C5C4E] text-white border-[#2C5C4E]' : 'bg-white text-[#2C5C4E] border-[#C6DFD5] hover:bg-[#EEFAF5]'}">ทั้งหมด (${beforeTambonList.length.toLocaleString()} คน)</button>`;
      const itemChips = grouped.map(g => {
        const isAct = String(selectedKey) === String(g.key);
        const safeKey = String(g.key).replace(/'/g, "\\'");
        return `<button type="button" onclick="selectDashDrilldownChip('${dim}', '${safeKey}')" class="px-3 py-1 rounded-full text-[11px] font-medium border transition ${isAct ? 'bg-[#2C5C4E] text-white border-[#2C5C4E]' : 'bg-white text-[#2F3633] border-[#EAE4DC] hover:border-[#3D7A68] hover:bg-[#EEFAF5]'}">${g.label} <strong class="${isAct ? 'text-[#A7F3D0]' : 'text-[#B55039]'}">(${g.count.toLocaleString()})</strong></button>`;
      }).join('');
      chipsEl.innerHTML = allChip + itemChips;
    }
  }

  if (!tbody) return;
  if (!canViewPersonalNames()) {
    tbody.innerHTML = renderPdpaLockRowHtml(7, 'รายชื่อบุคคลในตารางเจาะลึก');
    if (pagBar) pagBar.classList.add('hidden');
    return;
  }
  if (!finalList.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-center py-8 text-[#6E7B75]">ไม่พบรายชื่อที่ตรงกับเงื่อนไขการค้นหา</td></tr>';
    if (pagBar) pagBar.classList.add('hidden');
    return;
  }

  const visibleRows = finalList.slice(0, dashDrilldownState.limit);
  const groupPill = {
    staff: 'bg-[#EEFAF5] text-[#277358]',
    student: 'bg-[#FFF2EE] text-[#B55039]',
    public: 'bg-[#F5F1FF] text-[#6649AD]'
  };

  tbody.innerHTML = visibleRows.map((r, i) => `
    <tr class="hover:bg-[#FAF8F5] align-top">
      <td class="px-3 py-2.5 text-center text-[#6E7B75]">${i + 1}</td>
      <td class="px-3 py-2.5">
        <p class="font-semibold text-[#2F3633]">${r.fullName}</p>
        <div class="flex flex-wrap items-center gap-1.5 mt-0.5">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold ${groupPill[r.groupType] || ''}">${r.groupLabel}</span>
          <span class="text-[10px] text-[#6E7B75]">${r.subInfo}</span>
        </div>
      </td>
      <td class="px-3 py-2.5 text-[#4A5550]">
        <p class="font-medium text-[#2F3633]">${r.unitName}</p>
        <p class="text-[11px] text-[#277358] font-medium mt-0.5">${r.subdistrictName}</p>
      </td>
      <td class="px-3 py-2.5 text-center">${getTierBadgeHtml(r.tier)}</td>
      <td class="px-3 py-2.5 space-y-1">
        <div class="flex flex-wrap gap-1">
          ${getDoleCombinedBadgeHtml(r.raw, r.groupType)}
          ${getAipassBadgeHtml(r.raw)}
          ${getGeminiBadgeHtml(r.geminiStatus, r.groupType)}
        </div>
      </td>
      <td class="px-3 py-2.5 text-right whitespace-nowrap text-[#4A5550]">
        <span class="font-bold text-[#2C5C4E]">${r.score.toLocaleString()}</span> คะแนน
        <br><span class="text-[10px] text-[#6E7B75]">${r.lessons.toLocaleString()} บทเรียน</span>
      </td>
      <td class="px-3 py-2.5 text-[11px] text-[#4A5550] leading-relaxed min-w-[200px]">
        ${r.nextActionText}
      </td>
    </tr>
  `).join('');

  if (pagBar && showInfo) {
    const hasMore = finalList.length > visibleRows.length;
    pagBar.classList.toggle('hidden', !hasMore);
    showInfo.textContent = `กำลังแสดง ${visibleRows.length.toLocaleString()} จากทั้งหมด ${finalList.length.toLocaleString()} รายชื่อ`;
  }
}

function exportDashDrilldownExcel() {
  if (!canViewPersonalNames()) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ (PDPA)', text: 'กรุณาเข้าสู่ระบบด้วยบัญชีจังหวัด อำเภอ หรือตำบล ก่อนส่งออกใบรายชื่อบุคคล', confirmButtonColor: '#3D7A68' });
    return;
  }
  const unitId = document.getElementById('dd-unit')?.value || '';
  const unitObj = allUnits.find(u => String(u.unit_id) === String(unitId));
  const slug = unitObj ? unitObj.unit_code : 'ทั้งจังหวัดลำพูน';
  REPORT_ENGINE.exportExcel(
    dashDrilldownState.lastFiltered,
    'ใบรายชื่อติดตาม',
    `ใบรายชื่อติดตาม_AiPass_${slug}_${activeTermCode.replace('/', '-')}.xlsx`
  );
}

function renderDashboard4ColorTiers() {
  const filterVal = document.getElementById('dashTierGroupFilter')?.value || 'all';
  let targetList = [];
  if (filterVal === 'all' || filterVal === 'staff') {
    targetList = targetList.concat(dashUnifiedRows.staff.map(r => ({ row: r, g: 'staff' })));
  }
  if (filterVal === 'all' || filterVal === 'student') {
    targetList = targetList.concat(dashUnifiedRows.student.map(r => ({ row: r, g: 'student' })));
  }
  if (filterVal === 'all' || filterVal === 'public') {
    targetList = targetList.concat(dashUnifiedRows.public.map(r => ({ row: r, g: 'public' })));
  }

  let g = 0, b = 0, y = 0, rd = 0, gr = 0;
  targetList.forEach(item => {
    const t = classifyRecordStatus4Color(item.row, item.g);
    if (t === 'green_active') g++;
    else if (t === 'blue_pipeline') b++;
    else if (t === 'yellow_quick_win') y++;
    else if (t === 'gray_ineligible') gr++;
    else rd++;
  });
  const total = targetList.length;
  const pct = (n) => total > 0 ? `${((n / total) * 100).toFixed(1)}%` : '0%';

  document.getElementById('tier-green-cnt').textContent = `${g.toLocaleString()} คน`;
  document.getElementById('tier-blue-cnt').textContent = `${b.toLocaleString()} คน`;
  document.getElementById('tier-yellow-cnt').textContent = `${y.toLocaleString()} คน`;
  document.getElementById('tier-red-cnt').textContent = `${rd.toLocaleString()} คน`;
  const grayCntEl = document.getElementById('tier-gray-cnt');
  const grayPctEl = document.getElementById('tier-gray-pct');
  if (grayCntEl) grayCntEl.textContent = `${gr.toLocaleString()} คน`;
  if (grayPctEl) grayPctEl.textContent = pct(gr);
  document.getElementById('tier-green-pct').textContent = pct(g);
  document.getElementById('tier-blue-pct').textContent = pct(b);
  document.getElementById('tier-yellow-pct').textContent = pct(y);
  document.getElementById('tier-red-pct').textContent = pct(rd);
}

async function loadDashboardData() {
  try {
    syncScopeControlsToUser();
    const scope = getActiveDashboardScope();

    const [recRes, stfRes, stuRes, pubRes, reconRes, subQuotaRes, submRes] = await Promise.all([
      fetchAllRows(() => db.from('learning_records').select('unit_id, subdistrict_id, learner_type, learner_ref_id, course_id, cert_drive_url, record_mode').eq('term_id', activeTermId)),
      fetchAllRows(() => db.from('v_users_staff_public').select('*').eq('role', 'staff').eq('is_active', true)),
      fetchAllRows(() => db.from('learners_students').select('*').eq('academic_term', activeTermCode)),
      fetchAllRows(() => db.from('learners_public').select('*')),
      db.from('v_quota_reconciliation').select('*').eq('term_id', activeTermId),
      db.from('subdistrict_student_quotas').select('*').eq('term_id', activeTermId),
      db.from('unit_report_submissions').select('unit_id, subdistrict_id, scope_level, status').eq('term_id', activeTermId).eq('round_id', activeRoundId)
    ]);

    const matchesScope = (row) => {
      if (scope.unitId && String(row.unit_id) !== String(scope.unitId)) return false;
      if (scope.subdistrictId && String(row.subdistrict_id) !== String(scope.subdistrictId)) return false;
      return true;
    };

    const allStf = (stfRes.data || []).filter(matchesScope);
    const allStu = (stuRes.data || []).filter(matchesScope);
    const allPub = (pubRes.data || []).filter(matchesScope);
    const scopedRecs = (recRes.data || []).filter(matchesScope);
    const allSubm = submRes.data || [];

    dashUnifiedRows = { staff: allStf, student: allStu, public: allPub };
    REPORT_ENGINE.buildUnifiedRecords(allStf, allStu, allPub, allUnits, allSubdistricts);

    // ซิงก์ตัวกรองในแผงเจาะลึกรายชื่อให้เคารพสิทธิ์และขอบเขตพื้นที่ปัจจุบัน
    const ddUnit = document.getElementById('dd-unit');
    const ddSub = document.getElementById('dd-subdistrict');
    if (ddUnit) {
      if (!scope.canSelectUnit) {
        ddUnit.innerHTML = scope.unitObj
          ? `<option value="${scope.unitObj.unit_id}">${scope.unitObj.unit_name}</option>`
          : '<option value="">หน่วยงานของตนเอง</option>';
        ddUnit.value = scope.unitId || '';
        ddUnit.disabled = true;
      } else {
        ddUnit.disabled = false;
        ddUnit.value = scope.unitId || '';
      }
      populateDashDrilldownSubdistricts();
    }
    if (ddSub) {
      if (!scope.canSelectSub) {
        if (scope.subdistrictId && scope.subObj) {
          ddSub.innerHTML = `<option value="${scope.subObj.subdistrict_id}">${scope.subObj.subdistrict_name}</option>`;
          ddSub.value = scope.subdistrictId;
        } else {
          ddSub.innerHTML = '<option value="">เฉพาะหน่วยงานต้นสังกัด</option>';
          ddSub.value = '';
        }
        ddSub.disabled = true;
      } else {
        ddSub.disabled = false;
        ddSub.value = scope.subdistrictId || '';
      }
    }

    // อัปเดตหัวข้อและปุ่มสลับตามระดับพื้นที่ (จังหวัด / อำเภอ / ศกร.ระดับตำบล)
    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    if (scope.level === 'province') {
      setTxt('dashMainHeading', 'แดชบอร์ดภาพรวมจังหวัดลำพูน');
      setTxt('dashCaptureTitle', 'สรุปยอดผลการรายงาน AiPass จังหวัดลำพูน');
      setTxt('dashCaptureSubtitle', 'ยอดล่าสุด · รวบรวมข้อมูลการเรียนรู้ผ่านแพลตฟอร์ม Ai Pass แยกตามกลุ่มเป้าหมาย (9 หน่วยงาน)');
      setTxt('dscope-overview-label', 'ภาพรวมจังหวัดลำพูน');
      setTxt('dscope-units-label', 'เปรียบเทียบ 9 หน่วยงาน');
      setTxt('dashUnitsCompareTitle', 'เปรียบเทียบผลการดำเนินงาน 9 หน่วยงาน จังหวัดลำพูน');
      setTxt('dashUnitsCompareColName', 'หน่วยงาน / สกร.ระดับอำเภอ');
      setTxt('dash-quota-grand-label', 'ยอดลงทะเบียนรวมทั้งจังหวัด');
      setTxt('dashActionListTitle', 'ตารางสรุปและติดตามรายหน่วยงาน / สกร.ระดับอำเภอ (9 แห่ง)');
      setTxt('dashActionListColName', 'หน่วยงาน / สกร.ระดับอำเภอ');
    } else if (scope.level === 'district') {
      const distSubsCnt = allSubdistricts.filter(s => String(s.unit_id) === String(scope.unitId) && s.is_collectable).length;
      setTxt('dashMainHeading', `แดชบอร์ดภาพรวม — ${scope.label}`);
      setTxt('dashCaptureTitle', `สรุปยอดผลการรายงาน AiPass — ${scope.label}`);
      setTxt('dashCaptureSubtitle', distSubsCnt > 0
        ? `ภาพรวมระดับอำเภอ · ครอบคลุม ${distSubsCnt} ศกร.ระดับตำบลในสังกัด (ตรวจสอบรายตำบลได้ทันที)`
        : 'ภาพรวมเฉพาะหน่วยงานต้นสังกัด (บุคลากร นักศึกษา และประชาชน)');
      setTxt('dscope-overview-label', `ภาพรวม ${scope.label}`);
      setTxt('dscope-units-label', distSubsCnt > 0 ? 'เปรียบเทียบราย ศกร.ระดับตำบล' : 'สรุปรายกลุ่มในหน่วยงาน');
      setTxt('dashUnitsCompareTitle', distSubsCnt > 0 ? `เปรียบเทียบผลการดำเนินงานราย ศกร.ระดับตำบล — ${scope.label}` : `สรุปผลการดำเนินงาน — ${scope.label}`);
      setTxt('dashUnitsCompareColName', distSubsCnt > 0 ? 'ศกร.ระดับตำบล / หน่วยย่อย' : 'กลุ่มเป้าหมาย');
      setTxt('dash-quota-grand-label', `ยอดลงทะเบียนรวม (${scope.label})`);
      setTxt('dashActionListTitle', distSubsCnt > 0 ? `ตารางสรุปและติดตามราย ศกร.ระดับตำบล — ${scope.label}` : `ตารางสรุปและติดตามแยกตามกลุ่มเป้าหมาย — ${scope.label}`);
      setTxt('dashActionListColName', distSubsCnt > 0 ? 'ศกร.ระดับตำบล / หน่วยย่อย' : 'กลุ่มเป้าหมาย');
    } else {
      const parentName = scope.unitObj ? scope.unitObj.unit_name : '';
      setTxt('dashMainHeading', `แดชบอร์ดภาพรวม — ${scope.label}`);
      setTxt('dashCaptureTitle', `สรุปยอดผลการรายงาน AiPass — ${scope.label}`);
      setTxt('dashCaptureSubtitle', `สังกัด ${parentName} · ข้อมูลเฉพาะ ศกร.ระดับตำบล (บุคลากร นักศึกษา และประชาชน)`);
      setTxt('dscope-overview-label', `ภาพรวม ${scope.label}`);
      setTxt('dscope-units-label', 'สรุปรายกลุ่มในตำบล');
      setTxt('dashUnitsCompareTitle', `สรุปผลการดำเนินงานแยกกลุ่มเป้าหมาย — ${scope.label}`);
      setTxt('dashUnitsCompareColName', 'กลุ่มเป้าหมายในตำบล');
      setTxt('dash-quota-grand-label', `ยอดนักศึกษาเป้าหมาย (${scope.label})`);
      setTxt('dashActionListTitle', `ตารางสรุปและติดตามแยกกลุ่มเป้าหมาย — ${scope.label}`);
      setTxt('dashActionListColName', 'กลุ่มเป้าหมายในตำบล');
    }

    // 1. คอร์สเรียนจบ ชั่วโมงเรียนรู้ และใบรับรอง (คำนวณตรงจาก learning_records ในขอบเขตพื้นที่)
    const courseHoursMap = {};
    allCourses.forEach(c => { courseHoursMap[c.course_id] = Number(c.learning_hours || 0); });

    let totalHours = 0;
    const perPersonRec = {};
    scopedRecs.forEach(r => {
      const gKey = r.learner_type === 'staff' ? 'staff' : (r.learner_type === 'public' ? 'public' : 'student');
      const pk = `${gKey}_${r.learner_ref_id}`;
      if (!perPersonRec[pk]) perPersonRec[pk] = { courses: 0, certs: 0 };
      if (r.record_mode === 'course_completed') {
        totalHours += courseHoursMap[r.course_id] || 0;
        perPersonRec[pk].courses++;
      }
      if (r.cert_drive_url && r.cert_drive_url.trim() !== '') {
        perPersonRec[pk].certs++;
      }
    });

    const getEffCourses = (row, gKey) => {
      const refId = gKey === 'staff' ? row.staff_id : (gKey === 'student' ? row.student_id : row.public_id);
      const recC = (perPersonRec[`${gKey}_${refId}`]?.courses) || 0;
      return Math.max(Number(row.aipass_courses || 0), recC);
    };
    const getEffCerts = (row, gKey) => {
      const refId = gKey === 'staff' ? row.staff_id : (gKey === 'student' ? row.student_id : row.public_id);
      const recK = (perPersonRec[`${gKey}_${refId}`]?.certs) || 0;
      return Math.max(Number(row.aipass_certs || 0), recK);
    };

    let sumStaff = 0, sumPri = 0, sumJun = 0, sumSen = 0, sumVoc = 0, sumPub = 0;
    let certStf = 0, certPri = 0, certJun = 0, certSen = 0, certVoc = 0, certPub = 0;

    allStf.forEach(s => { sumStaff += getEffCourses(s, 'staff'); certStf += getEffCerts(s, 'staff'); });
    allStu.forEach(s => {
      const c = getEffCourses(s, 'student');
      const k = getEffCerts(s, 'student');
      if (s.education_level === 'ประถม') { sumPri += c; certPri += k; }
      else if (s.education_level === 'ม.ต้น') { sumJun += c; certJun += k; }
      else if (s.education_level === 'ม.ปลาย') { sumSen += c; certSen += k; }
      else if (s.education_level === 'ปวช.') { sumVoc += c; certVoc += k; }
    });
    allPub.forEach(p => { sumPub += getEffCourses(p, 'public'); certPub += getEffCerts(p, 'public'); });

    const totalRec = sumStaff + sumPri + sumJun + sumSen + sumVoc + sumPub;
    const certStu = certPri + certJun + certSen + certVoc;
    const totalCerts = certStf + certStu + certPub;

    // 2. นับผู้เข้าอบรม คะแนน และบทเรียนแยก 3 กลุ่มในขอบเขตพื้นที่
    const stfList = allStf.filter(x => isAipassRegistered(x));
    const stuList = allStu.filter(x => isAipassRegistered(x));
    const pubList = allPub.filter(x => isAipassRegistered(x));

    const stfPeople = stfList.length;
    const stfScore = stfList.reduce((s, x) => s + Number(x.aipass_score || 0), 0);
    const stfLessons = stfList.reduce((s, x) => s + Number(x.aipass_lessons || 0), 0);

    const stuPriCnt = stuList.filter(x => x.education_level === 'ประถม').length;
    const stuJunCnt = stuList.filter(x => x.education_level === 'ม.ต้น').length;
    const stuSenCnt = stuList.filter(x => x.education_level === 'ม.ปลาย').length;
    const stuVocCnt = stuList.filter(x => x.education_level === 'ปวช.').length;
    const stuPeople = stuList.length;
    const stuScore = stuList.reduce((s, x) => s + Number(x.aipass_score || 0), 0);
    const stuLessons = stuList.reduce((s, x) => s + Number(x.aipass_lessons || 0), 0);
    const stuCourses = sumPri + sumJun + sumSen + sumVoc;

    const pubPeople = pubList.length;
    const pubScore = pubList.reduce((s, x) => s + Number(x.aipass_score || 0), 0);
    const pubLessons = pubList.reduce((s, x) => s + Number(x.aipass_lessons || 0), 0);

    const totalPeople = stfPeople + stuPeople + pubPeople;
    const totalScore = stfScore + stuScore + pubScore;
    const totalLessons = stfLessons + stuLessons + pubLessons;
    const avgScoreAll = totalPeople > 0 ? (totalScore / totalPeople).toFixed(2) : '0.00';

    // สถิติ Unified Schema + 4 สีสถานะ แยก 3 กลุ่มในขอบเขตพื้นที่
    const dgStf = calcGroupUnifiedStats(allStf, 'staff');
    const dgStu = calcGroupUnifiedStats(allStu, 'student');
    const dgPub = calcGroupUnifiedStats(allPub, 'public');

    // แยกตัวหาร DOLE LD เฉพาะบุคลากร + นักศึกษาเท่านั้น (ไม่รวมประชาชน)
    const doleDenom = dgStf.total + dgStu.total;
    const doleRegTotal = dgStf.doleReg + dgStu.doleReg;
    const doleConsented4Total = dgStf.doleReady + dgStu.doleReady;
    const doleSkippedTotal = dgStf.doleSkipped + dgStu.doleSkipped;
    const doleQuickWinConsent = (dgStf.dolePartial + dgStu.dolePartial) + (dgStf.doleUnsure + dgStu.doleUnsure);
    const doleRegPct = doleDenom > 0 ? ((doleRegTotal / doleDenom) * 100).toFixed(1) : '0.0';
    const doleC4Pct = doleDenom > 0 ? ((doleConsented4Total / doleDenom) * 100).toFixed(1) : '0.0';

    const gemYesAll = dgStf.gemYes + dgStu.gemYes + dgPub.gemYes;
    const aipassAll = dgStf.aipassAnyReg + dgStu.aipassAnyReg + dgPub.aipassAnyReg;

    // 3. KPI ใบที่ 1: สถานะการส่งรายงานตามระดับพื้นที่
    if (scope.level === 'province') {
      const distSubms = allSubm.filter(x => x.scope_level === 'district');
      const sentUnits = distSubms.filter(x => ['submitted', 'verified'].includes(x.status)).length;
      const verifiedUnits = distSubms.filter(x => x.status === 'verified').length;
      setTxt('kpi6-units-sent', sentUnits);
      setTxt('kpi6-units-denom', '/9');
      setTxt('kpi6-units-label', 'หน่วยที่ส่งรายงาน');
      setTxt('kpi6-units-sub', `${Math.round((sentUnits / 9) * 100)}% ตรวจแล้ว ${verifiedUnits} หน่วย`);
    } else if (scope.level === 'district') {
      const reqSubs = allSubdistricts.filter(s => String(s.unit_id) === String(scope.unitId) && s.is_collectable);
      const subSubms = allSubm.filter(x => x.scope_level === 'subdistrict' && String(x.unit_id) === String(scope.unitId));
      const sentSubs = subSubms.filter(x => ['submitted', 'verified'].includes(x.status)).length;
      const verSubs = subSubms.filter(x => x.status === 'verified').length;
      const denom = reqSubs.length || 1;
      setTxt('kpi6-units-sent', sentSubs);
      setTxt('kpi6-units-denom', `/${reqSubs.length}`);
      setTxt('kpi6-units-label', 'ศกร.ระดับตำบลที่ส่งแล้ว');
      setTxt('kpi6-units-sub', `${Math.round((sentSubs / denom) * 100)}% ตรวจผ่าน ${verSubs} ตำบล`);
    } else {
      const mySubm = allSubm.find(x => x.scope_level === 'subdistrict' && String(x.subdistrict_id) === String(scope.subdistrictId));
      const stMap = { verified: 'ตรวจแล้ว', submitted: 'ส่งแล้ว', revision_requested: 'รอแก้ไข', draft: 'ฉบับร่าง' };
      const stTxt = mySubm ? (stMap[mySubm.status] || 'ยังไม่ส่ง') : 'ยังไม่ส่ง';
      setTxt('kpi6-units-sent', stTxt);
      setTxt('kpi6-units-denom', '');
      setTxt('kpi6-units-label', 'สถานะส่งรายงานตำบล');
      setTxt('kpi6-units-sub', scope.label);
    }

    // เติม 5 KPI Cards ที่เหลือ
    document.getElementById('kpi6-participants').textContent = totalPeople.toLocaleString();
    document.getElementById('kpi6-avg-score').textContent = Number(avgScoreAll).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    document.getElementById('kpi6-total-score').textContent = formatScoreShort(totalScore);
    document.getElementById('kpi-total-certs').textContent = totalCerts.toLocaleString();
    document.getElementById('kpi-total-records').textContent = totalRec.toLocaleString();
    document.getElementById('kpi6-lessons').textContent = totalLessons.toLocaleString();
    document.getElementById('kpi-total-hours').textContent = totalHours.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // การ์ด 1: บุคลากร
    document.getElementById('card-stf-people').textContent = stfPeople.toLocaleString();
    document.getElementById('card-stf-avgscore').textContent = (stfPeople > 0 ? stfScore / stfPeople : 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    document.getElementById('card-stf-certs').textContent = certStf.toLocaleString();
    document.getElementById('card-stf-courses').textContent = sumStaff.toLocaleString();
    document.getElementById('card-stf-lessons').textContent = stfLessons.toLocaleString();
    document.getElementById('card-stf-score').textContent = formatScoreShort(stfScore);
    document.getElementById('card-stf-avgcert').textContent = (stfPeople > 0 ? certStf / stfPeople : 0).toFixed(2);
    document.getElementById('card-stf-avgcourse').textContent = (stfPeople > 0 ? sumStaff / stfPeople : 0).toFixed(2);
    document.getElementById('card-stf-avglesson').textContent = (stfPeople > 0 ? stfLessons / stfPeople : 0).toFixed(1);
    document.getElementById('card-stf-dole').textContent = dgStf.doleReady.toLocaleString();
    document.getElementById('card-stf-1000').textContent = dgStf.score1000Plus.toLocaleString();
    document.getElementById('card-stf-gemini').textContent = dgStf.gemYes.toLocaleString();

    // การ์ด 2: นักศึกษา
    document.getElementById('card-stu-people').textContent = stuPeople.toLocaleString();
    document.getElementById('card-stu-avgscore').textContent = (stuPeople > 0 ? stuScore / stuPeople : 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    document.getElementById('card-stu-certs').textContent = certStu.toLocaleString();
    document.getElementById('card-stu-courses').textContent = stuCourses.toLocaleString();
    document.getElementById('card-stu-lessons').textContent = stuLessons.toLocaleString();
    document.getElementById('card-stu-score').textContent = formatScoreShort(stuScore);
    document.getElementById('card-stu-pri-cnt').textContent = stuPriCnt.toLocaleString();
    document.getElementById('card-stu-pri-cert').textContent = certPri.toLocaleString();
    document.getElementById('card-stu-jun-cnt').textContent = stuJunCnt.toLocaleString();
    document.getElementById('card-stu-jun-cert').textContent = certJun.toLocaleString();
    document.getElementById('card-stu-sen-cnt').textContent = stuSenCnt.toLocaleString();
    document.getElementById('card-stu-sen-cert').textContent = certSen.toLocaleString();
    document.getElementById('card-stu-voc-cnt').textContent = stuVocCnt.toLocaleString();
    document.getElementById('card-stu-voc-cert').textContent = certVoc.toLocaleString();
    document.getElementById('card-stu-avgcert').textContent = (stuPeople > 0 ? certStu / stuPeople : 0).toFixed(2);
    document.getElementById('card-stu-avgcourse').textContent = (stuPeople > 0 ? stuCourses / stuPeople : 0).toFixed(2);
    document.getElementById('card-stu-avglesson').textContent = (stuPeople > 0 ? stuLessons / stuPeople : 0).toFixed(1);
    document.getElementById('card-stu-dole').textContent = dgStu.doleReady.toLocaleString();
    document.getElementById('card-stu-1000').textContent = dgStu.score1000Plus.toLocaleString();
    document.getElementById('card-stu-gemini').textContent = dgStu.gemYes.toLocaleString();

    if (stuPeople > 0) {
      document.getElementById('bar-stu-pri').style.width = `${(stuPriCnt / stuPeople) * 100}%`;
      document.getElementById('bar-stu-jun').style.width = `${(stuJunCnt / stuPeople) * 100}%`;
      document.getElementById('bar-stu-sen').style.width = `${(stuSenCnt / stuPeople) * 100}%`;
      document.getElementById('bar-stu-voc').style.width = `${(stuVocCnt / stuPeople) * 100}%`;
    } else {
      ['bar-stu-pri', 'bar-stu-jun', 'bar-stu-sen', 'bar-stu-voc'].forEach(id => { document.getElementById(id).style.width = '25%'; });
    }

    // การ์ด 3: ประชาชนทั่วไป
    document.getElementById('card-pub-people').textContent = pubPeople.toLocaleString();
    document.getElementById('card-pub-avgscore').textContent = (pubPeople > 0 ? pubScore / pubPeople : 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    document.getElementById('card-pub-certs').textContent = certPub.toLocaleString();
    document.getElementById('card-pub-courses').textContent = sumPub.toLocaleString();
    document.getElementById('card-pub-lessons').textContent = pubLessons.toLocaleString();
    document.getElementById('card-pub-score').textContent = formatScoreShort(pubScore);
    document.getElementById('card-pub-avgcert').textContent = (pubPeople > 0 ? certPub / pubPeople : 0).toFixed(2);
    document.getElementById('card-pub-avgcourse').textContent = (pubPeople > 0 ? sumPub / pubPeople : 0).toFixed(2);
    document.getElementById('card-pub-avglesson').textContent = (pubPeople > 0 ? pubLessons / pubPeople : 0).toFixed(1);
    document.getElementById('card-pub-dole').textContent = dgPub.score1000Plus.toLocaleString();
    document.getElementById('card-pub-gemini').textContent = dgPub.gemYes.toLocaleString();

    // 4-Color Cards & DOLE Denominator Strip
    renderDashboard4ColorTiers();
    document.getElementById('kpi-gemini-active').textContent = gemYesAll.toLocaleString();
    document.getElementById('stat-dole-reg-pct').textContent = `${doleRegPct}%`;
    document.getElementById('stat-dole-reg-cnt').textContent = doleRegTotal.toLocaleString();
    document.getElementById('stat-dole-denom').textContent = doleDenom.toLocaleString();
    document.getElementById('stat-dole-ld').textContent = `${doleConsented4Total.toLocaleString()} คน`;
    document.getElementById('stat-dole-4-pct').textContent = `${doleC4Pct}%`;
    document.getElementById('stat-dole-prev').textContent = `${doleQuickWinConsent.toLocaleString()} คน`;
    document.getElementById('stat-dole-skipped').textContent = `${doleSkippedTotal.toLocaleString()} คน`;

    // 4. ตารางเปรียบเทียบ View 2 (จังหวัด -> 9 หน่วย | อำเภอ -> ราย ศกร.ระดับตำบล | ตำบล -> รายกลุ่มในตำบล)
    const compareExportRows = [];
    if (scope.level === 'province') {
      document.getElementById('dashUnitsCompareBody').innerHTML = allUnits.map(u => {
        const uStf = stfList.filter(x => x.unit_id === u.unit_id);
        const uStu = stuList.filter(x => x.unit_id === u.unit_id);
        const uPub = pubList.filter(x => x.unit_id === u.unit_id);
        const uRecs = scopedRecs.filter(x => x.unit_id === u.unit_id);
        const uCourses = uRecs.filter(x => x.record_mode === 'course_completed').length;
        const uCerts = uRecs.filter(x => x.cert_drive_url && x.cert_drive_url.trim() !== '').length;
        const uStfScore = uStf.reduce((s, x) => s + Number(x.aipass_score || 0), 0);
        compareExportRows.push({
          'รหัส': u.unit_code, 'หน่วยงาน': u.unit_name, 'บุคลากร(คน)': uStf.length,
          'นักศึกษา(คน)': uStu.length, 'ประชาชน(คน)': uPub.length, 'คอร์สจบ': uCourses,
          'ใบรับรอง': uCerts, 'คะแนนรวมบุคลากร': uStfScore
        });
        return `
          <tr class="hover:bg-[#FAF8F5]">
            <td class="px-3 py-2 text-[#6E7B75]">${u.unit_code}</td>
            <td class="px-3 py-2 font-medium text-[#2F3633]">${u.unit_name}</td>
            <td class="px-3 py-2 text-center font-semibold text-[#2C5C4E]">${uStf.length.toLocaleString()}</td>
            <td class="px-3 py-2 text-center font-semibold text-[#B55941]">${uStu.length.toLocaleString()}</td>
            <td class="px-3 py-2 text-center text-[#644891]">${uPub.length.toLocaleString()}</td>
            <td class="px-3 py-2 text-center font-bold">${uCourses.toLocaleString()}</td>
            <td class="px-3 py-2 text-center">${uCerts.toLocaleString()}</td>
            <td class="px-3 py-2 text-right text-[#6E7B75]">${uStfScore.toLocaleString()}</td>
          </tr>
        `;
      }).join('');
    } else if (scope.level === 'district') {
      const distSubs = allSubdistricts.filter(s => String(s.unit_id) === String(scope.unitId));
      const rowsToShow = distSubs.length
        ? [...distSubs.map((s, idx) => ({ code: idx + 1, id: s.subdistrict_id, name: s.subdistrict_name })), { code: '-', id: null, name: 'ประจำสำนักงานอำเภอ (ไม่ระบุตำบล)' }]
        : [{ code: '1', id: null, name: scope.label }];
      document.getElementById('dashUnitsCompareBody').innerHTML = rowsToShow.map(sb => {
        const matchSub = (x) => sb.id === null ? !x.subdistrict_id : String(x.subdistrict_id) === String(sb.id);
        const sStf = stfList.filter(matchSub);
        const sStu = stuList.filter(matchSub);
        const sPub = pubList.filter(matchSub);
        const sRecs = scopedRecs.filter(matchSub);
        const sCourses = sRecs.filter(x => x.record_mode === 'course_completed').length;
        const sCerts = sRecs.filter(x => x.cert_drive_url && x.cert_drive_url.trim() !== '').length;
        const sStfScore = sStf.reduce((s, x) => s + Number(x.aipass_score || 0), 0);
        compareExportRows.push({
          'ลำดับ': sb.code, 'ศกร.ระดับตำบล': sb.name, 'บุคลากร(คน)': sStf.length,
          'นักศึกษา(คน)': sStu.length, 'ประชาชน(คน)': sPub.length, 'คอร์สจบ': sCourses,
          'ใบรับรอง': sCerts, 'คะแนนรวมบุคลากร': sStfScore
        });
        return `
          <tr class="hover:bg-[#FAF8F5]">
            <td class="px-3 py-2 text-[#6E7B75]">${sb.code}</td>
            <td class="px-3 py-2 font-medium text-[#2F3633]">${sb.name}</td>
            <td class="px-3 py-2 text-center font-semibold text-[#2C5C4E]">${sStf.length.toLocaleString()}</td>
            <td class="px-3 py-2 text-center font-semibold text-[#B55941]">${sStu.length.toLocaleString()}</td>
            <td class="px-3 py-2 text-center text-[#644891]">${sPub.length.toLocaleString()}</td>
            <td class="px-3 py-2 text-center font-bold">${sCourses.toLocaleString()}</td>
            <td class="px-3 py-2 text-center">${sCerts.toLocaleString()}</td>
            <td class="px-3 py-2 text-right text-[#6E7B75]">${sStfScore.toLocaleString()}</td>
          </tr>
        `;
      }).join('');
    } else {
      const tambonBreakdown = [
        { code: '1', name: 'บุคลากรในตำบล', stf: stfPeople, stu: 0, pub: 0, courses: sumStaff, certs: certStf, score: stfScore },
        { code: '2', name: 'นักศึกษา (ประถม/ม.ต้น/ม.ปลาย/ปวช.)', stf: 0, stu: stuPeople, pub: 0, courses: stuCourses, certs: certStu, score: stuScore },
        { code: '3', name: 'ประชาชนทั่วไปในตำบล', stf: 0, stu: 0, pub: pubPeople, courses: sumPub, certs: certPub, score: pubScore }
      ];
      document.getElementById('dashUnitsCompareBody').innerHTML = tambonBreakdown.map(b => {
        compareExportRows.push({
          'ลำดับ': b.code, 'กลุ่มเป้าหมาย': b.name, 'บุคลากร(คน)': b.stf, 'นักศึกษา(คน)': b.stu,
          'ประชาชน(คน)': b.pub, 'คอร์สจบ': b.courses, 'ใบรับรอง': b.certs, 'คะแนนรวม': b.score
        });
        return `
          <tr class="hover:bg-[#FAF8F5]">
            <td class="px-3 py-2 text-[#6E7B75]">${b.code}</td>
            <td class="px-3 py-2 font-medium text-[#2F3633]">${b.name}</td>
            <td class="px-3 py-2 text-center font-semibold text-[#2C5C4E]">${b.stf.toLocaleString()}</td>
            <td class="px-3 py-2 text-center font-semibold text-[#B55941]">${b.stu.toLocaleString()}</td>
            <td class="px-3 py-2 text-center text-[#644891]">${b.pub.toLocaleString()}</td>
            <td class="px-3 py-2 text-center font-bold">${b.courses.toLocaleString()}</td>
            <td class="px-3 py-2 text-center">${b.certs.toLocaleString()}</td>
            <td class="px-3 py-2 text-right text-[#6E7B75]">${b.score.toLocaleString()}</td>
          </tr>
        `;
      }).join('');
    }

    // 5. ตารางสรุป 3 กลุ่ม (คลิกตัวเลขเพื่อเจาะลึกรายชื่อได้ทันที)
    const dgRowsMeta = [
      { key: 'staff', label: 'บุคลากร', page: 'form-staff', badge: 'bg-[#EEFAF5] text-[#277358]', stats: dgStf, isPublic: false },
      { key: 'student', label: 'นักศึกษา', page: 'form-student', badge: 'bg-[#FFF2EE] text-[#B55039]', stats: dgStu, isPublic: false },
      { key: 'public', label: 'ประชาชนทั่วไป', page: 'form-public', badge: 'bg-[#F5F1FF] text-[#6649AD]', stats: dgPub, isPublic: true }
    ];
    const sumTierG = dgStf.tierGreen + dgStu.tierGreen + dgPub.tierGreen;
    const sumTierB = dgStf.tierBlue + dgStu.tierBlue + dgPub.tierBlue;
    const sumTierY = dgStf.tierYellow + dgStu.tierYellow + dgPub.tierYellow;
    const sumTierR = dgStf.tierRed + dgStu.tierRed + dgPub.tierRed;
    const sumTierGray = dgStf.tierGray + dgStu.tierGray + dgPub.tierGray;
    const sumScore1000 = dgStf.score1000Plus + dgStu.score1000Plus + dgPub.score1000Plus;

    const mkGrpBtn = (cnt, grpKey, tierKey, cls) => cnt > 0
      ? `<button type="button" onclick="openDashDrilldown({ groupType: '${grpKey}', tier: '${tierKey}' })" class="px-2 py-0.5 rounded-lg font-bold underline decoration-dotted hover:bg-[#FAF8F5] ${cls}" title="คลิกเพื่อเจาะลึกดูรายชื่อ">${cnt.toLocaleString()}</button>`
      : `<span class="text-gray-400">0</span>`;

    document.getElementById('dashDoleGeminiGroupBody').innerHTML = dgRowsMeta.map(m => `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3.5 py-2.5"><span class="px-2.5 py-1 rounded-full font-semibold ${m.badge}">${m.label}</span></td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(m.stats.total, m.key, '', 'text-[#2F3633]')}</td>
        <td class="px-3.5 py-2.5 text-center">${m.isPublic ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">ไม่เข้าข่าย (AiPASS ตรง)</span>' : `<span class="text-[#277358] font-semibold">${m.stats.doleReady.toLocaleString()}</span> <span class="text-[10px] text-[#6E7B75]">(${m.stats.total > 0 ? ((m.stats.doleReady / m.stats.total) * 100).toFixed(0) : 0}%)</span>`}</td>
        <td class="px-3.5 py-2.5 text-center text-[#6649AD] font-medium">${m.stats.aipassAnyReg.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#A87010] font-semibold">${m.stats.score1000Plus.toLocaleString()} <span class="text-[10px] font-normal text-[#6E7B75]">(${m.stats.total > 0 ? ((m.stats.score1000Plus / m.stats.total) * 100).toFixed(0) : 0}%)</span></td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(m.stats.tierGreen, m.key, 'green_active', 'text-[#1B4E3C]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(m.stats.tierBlue, m.key, 'blue_pipeline', 'text-[#3568A3]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(m.stats.tierYellow, m.key, 'yellow_quick_win', 'text-[#A87010]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(m.stats.tierRed, m.key, 'red_action', 'text-[#B55039]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(m.stats.tierGray, m.key, 'gray_ineligible', 'text-[#475569]')}</td>
        <td class="px-3.5 py-2.5 text-center">
          ${canAccessFormPage(m.page)
            ? `<button onclick="switchPage('${m.page}')" class="px-2.5 py-1 rounded-lg bg-[#FAF8F5] border border-[#EAE4DC] text-[#2C5C4E] font-medium hover:bg-[#EBF4F0]">เปิดฟอร์ม →</button>`
            : (!currentUser
                ? `<button onclick="openLoginModal()" class="px-2.5 py-1 rounded-lg bg-[#FAF8F5] border border-[#EAE4DC] text-[#6E7B75] text-[11px] hover:bg-[#EBF4F0] hover:text-[#2C5C4E]">เข้าสู่ระบบเพื่อรายงาน</button>`
                : `<span class="text-[10px] text-[#8C9893]">${m.page === 'form-staff' ? 'บันทึกผ่านบัญชีบุคลากร' : 'บันทึกผ่านบัญชีสถานศึกษา'}</span>`)}
        </td>
      </tr>
    `).join('') + `
      <tr class="bg-[#FAF8F5] font-bold text-[#2C5C4E] border-t-2 border-[#EAE4DC]">
        <td class="px-3.5 py-2.5">รวม (${scope.label})</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(dgStf.total + dgStu.total + dgPub.total, 'all', '', 'text-[#2C5C4E]')}</td>
        <td class="px-3.5 py-2.5 text-center text-[#277358]">${doleConsented4Total.toLocaleString()} <span class="text-[10px] font-normal">(${doleC4Pct}% ของ ${doleDenom})</span></td>
        <td class="px-3.5 py-2.5 text-center text-[#6649AD]">${aipassAll.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#A87010]">${sumScore1000.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(sumTierG, 'all', 'green_active', 'text-[#1B4E3C]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(sumTierB, 'all', 'blue_pipeline', 'text-[#3568A3]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(sumTierY, 'all', 'yellow_quick_win', 'text-[#A87010]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(sumTierR, 'all', 'red_action', 'text-[#B55039]')}</td>
        <td class="px-3.5 py-2.5 text-center">${mkGrpBtn(sumTierGray, 'all', 'gray_ineligible', 'text-[#475569]')}</td>
        <td class="px-3.5 py-2.5 text-center text-[11px] font-normal text-[#6E7B75]">ครบ 3 กลุ่ม</td>
      </tr>
    `;

    // 6. ตารางสรุปและติดตามรายหน่วยย่อย (จังหวัด -> 9 หน่วยงาน | อำเภอ -> ราย ศกร.ระดับตำบล | ตำบล -> แยก 3 กลุ่ม)
    const buildTrackRowStats = (label, code, stfSub, stuSub, pubSub, clickParams) => {
      const uStf = calcGroupUnifiedStats(stfSub, 'staff');
      const uStu = calcGroupUnifiedStats(stuSub, 'student');
      const uPub = calcGroupUnifiedStats(pubSub, 'public');
      const uDoleDenom = uStf.total + uStu.total;
      const uDoleC4 = uStf.doleReady + uStu.doleReady;
      const uDoleSkipped = uStf.doleSkipped + uStu.doleSkipped;
      const uDolePct = uDoleDenom > 0 ? ((uDoleC4 / uDoleDenom) * 100).toFixed(1) : '0.0';
      const uGreen = uStf.tierGreen + uStu.tierGreen + uPub.tierGreen;
      const uBlue = uStf.tierBlue + uStu.tierBlue + uPub.tierBlue;
      const uYellow = uStf.tierYellow + uStu.tierYellow + uPub.tierYellow;
      const uRed = uStf.tierRed + uStu.tierRed + uPub.tierRed;
      const uGray = uStf.tierGray + uStu.tierGray + uPub.tierGray;
      const uReadyClaim = uStf.readyToClaim1000 + uStu.readyToClaim1000 + uPub.readyToClaim1000;
      const uCollectingAll = uStf.gemCollecting + uStu.gemCollecting + uPub.gemCollecting;
      const uWaitingAipass = uStf.gemWaitingAccount + uStu.gemWaitingAccount;

      const hints = [];
      if (uDoleSkipped > 0) hints.push(`กดข้าม DOLE LD ${uDoleSkipped} คน`);
      if (uWaitingAipass > 0) hints.push(`รอเปิดบัญชี AiPASS ${uWaitingAipass} คน`);
      if (uReadyClaim > 0) hints.push(`ครบ 1,000 รอกดรับสิทธิ์ ${uReadyClaim} คน`);
      if (uCollectingAll > 0) hints.push(`กำลังเก็บครบ 1,000 คะแนน (${uCollectingAll} คน)`);
      if ((uStf.dolePartial + uStu.dolePartial) > 0) hints.push(`ยินยอมไม่ครบ 4 ข้อ ${uStf.dolePartial + uStu.dolePartial} คน`);
      if (uGray > 0) hints.push(`ไม่เข้าเกณฑ์ (<15/ต่างด้าว) ${uGray} คน`);
      if (hints.length === 0) hints.push(uYellow + uRed === 0 ? '✓ สถานะปกติ' : 'ติดตามการยืนยันตัวตน/รับสิทธิ์');

      return {
        code, name: label, doleDenom: uDoleDenom, doleC4: uDoleC4, dolePct: uDolePct, doleSkipped: uDoleSkipped,
        green: uGreen, blue: uBlue, yellow: uYellow, red: uRed, gray: uGray,
        priorityScore: uYellow + uRed,
        hintText: hints.join(' · '),
        clickParams
      };
    };

    let trackRows = [];
    if (scope.level === 'province') {
      trackRows = allUnits.map(u => buildTrackRowStats(
        u.unit_name, u.unit_code,
        allStf.filter(x => x.unit_id === u.unit_id),
        allStu.filter(x => x.unit_id === u.unit_id),
        allPub.filter(x => x.unit_id === u.unit_id),
        `unitId: ${u.unit_id}`
      ));
    } else if (scope.level === 'district') {
      const distSubs = allSubdistricts.filter(s => String(s.unit_id) === String(scope.unitId));
      if (distSubs.length) {
        trackRows = distSubs.map((s, idx) => buildTrackRowStats(
          s.subdistrict_name, String(idx + 1),
          allStf.filter(x => String(x.subdistrict_id) === String(s.subdistrict_id)),
          allStu.filter(x => String(x.subdistrict_id) === String(s.subdistrict_id)),
          allPub.filter(x => String(x.subdistrict_id) === String(s.subdistrict_id)),
          `unitId: ${scope.unitId}, subdistrictId: '${s.subdistrict_id}'`
        ));
        const noSubStf = allStf.filter(x => !x.subdistrict_id);
        const noSubStu = allStu.filter(x => !x.subdistrict_id);
        const noSubPub = allPub.filter(x => !x.subdistrict_id);
        if (noSubStf.length || noSubStu.length || noSubPub.length) {
          trackRows.push(buildTrackRowStats(
            'ประจำสำนักงานอำเภอ (ไม่ระบุตำบล)', '-',
            noSubStf, noSubStu, noSubPub,
            `unitId: ${scope.unitId}, subdistrictId: '__none__'`
          ));
        }
      } else {
        trackRows = [
          buildTrackRowStats('บุคลากร', '1', allStf, [], [], `unitId: ${scope.unitId}, groupType: 'staff'`),
          buildTrackRowStats('นักศึกษา', '2', [], allStu, [], `unitId: ${scope.unitId}, groupType: 'student'`),
          buildTrackRowStats('ประชาชนทั่วไป', '3', [], [], allPub, `unitId: ${scope.unitId}, groupType: 'public'`)
        ];
      }
    } else {
      trackRows = [
        buildTrackRowStats('บุคลากรในตำบล', '1', allStf, [], [], `unitId: ${scope.unitId}, subdistrictId: '${scope.subdistrictId}', groupType: 'staff'`),
        buildTrackRowStats('นักศึกษาในตำบล', '2', [], allStu, [], `unitId: ${scope.unitId}, subdistrictId: '${scope.subdistrictId}', groupType: 'student'`),
        buildTrackRowStats('ประชาชนทั่วไปในตำบล', '3', [], [], allPub, `unitId: ${scope.unitId}, subdistrictId: '${scope.subdistrictId}', groupType: 'public'`)
      ];
    }

    const sortedAction = [...trackRows].sort((a, b) => b.priorityScore - a.priorityScore);
    const mkTrackBtn = (cnt, paramsStr, tierKey, cls) => cnt > 0
      ? `<button type="button" onclick="openDashDrilldown({ ${paramsStr}, tier: '${tierKey}' })" class="px-2 py-0.5 rounded-lg font-bold underline decoration-dotted hover:bg-[#FAF8F5] ${cls}" title="คลิกเพื่อเจาะลึกดูรายชื่อ">${cnt.toLocaleString()}</button>`
      : `<span class="text-gray-400">0</span>`;

    document.getElementById('dashActionListBody').innerHTML = sortedAction.map(u => `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 font-medium text-[#2F3633]">${u.name}</td>
        <td class="px-3 py-2.5 text-center"><span class="font-semibold text-[#277358]">${u.dolePct}%</span> <span class="text-[10px] text-[#6E7B75]">(${u.doleC4}/${u.doleDenom})</span></td>
        <td class="px-3 py-2.5 text-center">${mkTrackBtn(u.green, u.clickParams, 'green_active', 'text-[#1B4E3C]')}</td>
        <td class="px-3 py-2.5 text-center">${mkTrackBtn(u.blue, u.clickParams, 'blue_pipeline', 'text-[#3568A3]')}</td>
        <td class="px-3 py-2.5 text-center">${mkTrackBtn(u.yellow, u.clickParams, 'yellow_quick_win', 'text-[#A87010]')}</td>
        <td class="px-3 py-2.5 text-center">${mkTrackBtn(u.red, u.clickParams, 'red_action', 'text-[#B55039]')}</td>
        <td class="px-3 py-2.5 text-center">${mkTrackBtn(u.gray, u.clickParams, 'gray_ineligible', 'text-[#475569]')}</td>
        <td class="px-3 py-2.5 text-[11px] text-[#4A5550]">${u.hintText}</td>
        <td class="px-3 py-2.5 text-center whitespace-nowrap">
          <button type="button" onclick="openDashDrilldown({ ${u.clickParams}, tier: '${u.priorityScore > 0 ? 'need_followup' : ''}' })" class="px-2.5 py-1 rounded-lg bg-[#EEFAF5] border border-[#C6ECDC] text-[#277358] font-medium hover:bg-[#DCF3E9]">ดูรายชื่อ →</button>
        </td>
      </tr>
    `).join('');

    // เรนเดอร์ตารางเจาะลึกรายชื่อด้านล่างแดชบอร์ด
    updateExecutivePresetHighlight();
    renderDashDrilldown();

    // Cache สำหรับ Export Excel
    dashSummaryCache.groups = [
      { 'พื้นที่': scope.label, 'กลุ่มเป้าหมาย': 'บุคลากร', 'ผู้เข้าอบรม(คน)': stfPeople, 'คะแนนรวม': stfScore, 'ใบรับรอง': certStf, 'คอร์ส': sumStaff, 'บทเรียน': stfLessons, 'DOLE LD เรียบร้อย': dgStf.doleReady, 'Gemini Active/รอเปิด': dgStf.gemYes },
      { 'พื้นที่': scope.label, 'กลุ่มเป้าหมาย': 'นักศึกษา (รวม 4 ระดับ)', 'ผู้เข้าอบรม(คน)': stuPeople, 'คะแนนรวม': stuScore, 'ใบรับรอง': certStu, 'คอร์ส': stuCourses, 'บทเรียน': stuLessons, 'DOLE LD เรียบร้อย': dgStu.doleReady, 'Gemini Active/รอเปิด': dgStu.gemYes },
      { 'พื้นที่': scope.label, 'กลุ่มเป้าหมาย': 'ประชาชนทั่วไป', 'ผู้เข้าอบรม(คน)': pubPeople, 'คะแนนรวม': pubScore, 'ใบรับรอง': certPub, 'คอร์ส': sumPub, 'บทเรียน': pubLessons, 'DOLE LD เรียบร้อย': 'NOT_APPLICABLE', 'Gemini Active/รอเปิด': dgPub.gemYes }
    ];
    dashSummaryCache.doleGeminiGroups = dgRowsMeta.map(m => ({
      'พื้นที่': scope.label,
      'กลุ่มเป้าหมาย': m.label,
      'ผู้รายงานทั้งหมด(คน)': m.stats.total,
      'DOLE LD เรียบร้อย (ครบ 4 ข้อ/สมัครเดิม)': m.isPublic ? 'NOT_APPLICABLE' : m.stats.doleReady,
      'DOLE LD กดข้ามขั้นตอนนี้': m.isPublic ? 'NOT_APPLICABLE' : m.stats.doleSkipped,
      'TH AI Passport (ยืนยันตัวตนแล้ว)': m.stats.aipassVerified,
      'รอเปิดบัญชี TH AI Passport (ผ่าน DOLE LD)': m.isPublic ? 'NOT_APPLICABLE' : m.stats.gemWaitingAccount,
      'คะแนนถึง 1,000+ (พร้อมรับสิทธิ์)': m.stats.score1000Plus,
      'ครบ 1,000 รอกดรับสิทธิ์': m.stats.readyToClaim1000,
      'ใช้งานครบทั้งระบบแล้ว': m.stats.tierGreen,
      'รอเปิดบัญชี / รอเปิดสิทธิ์': m.stats.tierBlue,
      'กำลังดำเนินการ (เร่งรัดได้)': m.stats.tierYellow,
      'ยังไม่ดำเนินการ / กดข้าม': m.stats.tierRed,
      'ไม่เข้าเกณฑ์ (<15 ปี/ต่างด้าว)': m.stats.tierGray,
      'DOLE LD รหัส G-Code (ต่างด้าว)': m.isPublic ? 'NOT_APPLICABLE' : m.stats.doleGcode
    }));
    dashSummaryCache.doleGeminiUnits = sortedAction.map(u => ({
      'รหัส/ลำดับ': u.code, 'หน่วยงาน/พื้นที่ย่อย': u.name,
      'กลุ่มเป้าหมาย DOLE LD (บุคลากร+นศ.)': u.doleDenom,
      'DOLE LD เรียบร้อย (ครบ 4 ข้อ/สมัครเดิม)': u.doleC4,
      'ร้อยละ DOLE LD เรียบร้อย (%)': u.dolePct,
      'กลุ่มกดข้ามขั้นตอนนี้': u.doleSkipped,
      'ใช้งานครบแล้ว': u.green, 'รอเปิดบัญชี/สิทธิ์': u.blue, 'กำลังดำเนินการ (เร่งรัดได้)': u.yellow, 'ยังไม่ดำเนินการ/กดข้าม': u.red, 'ไม่เข้าเกณฑ์ (<15/ต่างด้าว)': u.gray,
      'ประเด็นเร่งรัด': u.hintText
    }));
    dashSummaryCache.units = compareExportRows;

    // 7. เป้าหมายนักศึกษา (Top-Down) ตามระดับพื้นที่ (จังหวัด / อำเภอ / ตำบล)
    document.getElementById('grp-staff').textContent = sumStaff.toLocaleString();
    document.getElementById('grp-primary').textContent = sumPri.toLocaleString();
    document.getElementById('grp-junior').textContent = sumJun.toLocaleString();
    document.getElementById('grp-senior').textContent = sumSen.toLocaleString();
    document.getElementById('grp-vocational').textContent = sumVoc.toLocaleString();
    document.getElementById('grp-public').textContent = sumPub.toLocaleString();

    let qGrand = 0, qPrison = 0, qNet = 0, qPri = 0, qJun = 0, qSen = 0, qVoc = 0;
    if (scope.level === 'subdistrict') {
      const sq = (subQuotaRes.data || []).find(x => String(x.subdistrict_id) === String(scope.subdistrictId));
      if (sq) {
        qPri = Number(sq.qty_primary || 0);
        qJun = Number(sq.qty_junior || 0);
        qSen = Number(sq.qty_senior || 0);
        qVoc = Number(sq.qty_vocational || 0);
        qGrand = qPri + qJun + qSen + qVoc;
        qPrison = (scope.subObj && scope.subObj.subdistrict_type === 'prison') ? qGrand : 0;
      }
    } else {
      const filteredRecon = scope.level === 'district'
        ? (reconRes.data || []).filter(r => String(r.unit_id) === String(scope.unitId))
        : (reconRes.data || []);
      filteredRecon.forEach(r => {
        qGrand += Number(r.target_total || 0);
        qPrison += Number(r.prison_total || 0);
        qPri += Number(r.target_primary || 0);
        qJun += Number(r.target_junior || 0);
        qSen += Number(r.target_senior || 0);
        qVoc += Number(r.target_vocational || 0);
      });
    }
    qNet = Math.max(0, qGrand - qPrison);

    document.getElementById('dash-quota-grand').textContent = qGrand.toLocaleString();
    document.getElementById('dash-quota-prison').textContent = qPrison.toLocaleString();
    document.getElementById('dash-quota-net').textContent = qNet.toLocaleString();
    document.getElementById('dash-quota-voc').textContent = qVoc.toLocaleString();
    document.getElementById('tgt-primary').textContent = qPri.toLocaleString();
    document.getElementById('tgt-junior').textContent = qJun.toLocaleString();
    document.getElementById('tgt-senior').textContent = qSen.toLocaleString();
    document.getElementById('tgt-vocational').textContent = qVoc.toLocaleString();
  } catch (err) {
    console.error('Dashboard load error:', err);
  }
}

// ======================== PAGE 1D: INDIVIDUAL AI PASS REPORT (STAFF / STUDENT / PUBLIC) ========================
const INDIVIDUAL_GROUP_META = {
  staff: {
    key: 'staff',
    label: 'บุคลากร',
    roleCol: 'ตำแหน่ง',
    countHeader: 'จำนวนบุคลากร',
    theadGrad: 'from-[#1D5142] via-[#286654] to-[#347864]',
    tfootGrad: 'from-[#1D5142] to-[#2A6856]',
    sheetName: 'รายบุคคล_บุคลากร'
  },
  student: {
    key: 'student',
    label: 'นักศึกษา',
    roleCol: 'ระดับชั้น / ศกร.ระดับตำบล',
    countHeader: 'จำนวนนักศึกษา',
    theadGrad: 'from-[#8A3927] via-[#A84A35] to-[#C25C45]',
    tfootGrad: 'from-[#8A3927] to-[#A84A35]',
    sheetName: 'รายบุคคล_นักศึกษา'
  },
  public: {
    key: 'public',
    label: 'ประชาชนทั่วไป',
    roleCol: 'อาชีพ / พื้นที่',
    countHeader: 'จำนวนประชาชน',
    theadGrad: 'from-[#442D75] via-[#5B3E99] to-[#7455B8]',
    tfootGrad: 'from-[#442D75] to-[#5B3E99]',
    sheetName: 'รายบุคคล_ประชาชน'
  }
};

let individualReportState = {
  group: 'staff',
  limit: 100,
  datasets: { staff: [], student: [], public: [] },
  lastFiltered: []
};

async function loadIndividualReportPage() {
  try {
    syncScopeControlsToUser();
    const access = getUserAccessScope();
    const scope = getActiveDashboardScope();

    // ปุ่ม Export แยก 9 ชีต แสดงเฉพาะระดับจังหวัด (ไม่ได้ถูกล็อกสิทธิ์)
    const btn9 = document.getElementById('btnIndExport9Units');
    if (btn9) btn9.classList.toggle('hidden', access.isLocked);

    // ตั้งค่า Dropdown หน่วยงานตามสิทธิ์ล็อก
    const uSel = document.getElementById('ind-unit');
    if (uSel) {
      if (!access.canSelectUnit && access.lockedUnitId) {
        const ownUnit = allUnits.find(u => String(u.unit_id) === String(access.lockedUnitId));
        uSel.innerHTML = ownUnit
          ? `<option value="${ownUnit.unit_id}">${ownUnit.unit_name}</option>`
          : '<option value="">หน่วยงานของตนเอง</option>';
        uSel.value = access.lockedUnitId;
        uSel.disabled = true;
      } else {
        const prevU = uSel.value || scope.unitId || '';
        uSel.innerHTML = '<option value="">ทั้งจังหวัดลำพูน (9 หน่วยงาน)</option>' +
          allUnits.map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
        uSel.value = prevU;
        uSel.disabled = false;
      }
    }
    populateIndividualSubdistricts();

    // ปุ่มนำเข้านักศึกษา Excel และปุ่มยกยอดรายชื่อนักศึกษาสำหรับจังหวัด/อำเภอ/ตำบล
    ensureStudentRolloverButtons();
    const canImpStu = !!(currentUser && ['super_admin', 'district_admin', 'subdistrict_admin'].includes(currentUser.role));
    const btnStuImpInd = document.getElementById('btnIndImportStudents');
    if (btnStuImpInd) btnStuImpInd.classList.toggle('hidden', !canImpStu);
    const btnRollInd = document.getElementById('btnIndStudentRolloverTerm');
    if (btnRollInd) btnRollInd.classList.toggle('hidden', !canImpStu);

    // ดึงข้อมูล 3 กลุ่ม + ประวัติการเรียน (รองรับเกิน 1,000 แถวไม่ตัดข้อมูล)
    const buildScoped = (table, selectCols, extraFn, orderCol) => () => {
      let q = db.from(table).select(selectCols);
      if (extraFn) q = extraFn(q);
      if (access.isLocked && access.lockedUnitId) q = q.eq('unit_id', parseInt(access.lockedUnitId));
      if (access.isLocked && access.lockedSubId) q = q.eq('subdistrict_id', parseInt(access.lockedSubId));
      if (orderCol) q = q.order(orderCol, { ascending: true });
      return q;
    };

    const [stfRes, stuRes, pubRes, recRes] = await Promise.all([
      fetchAllRows(buildScoped('v_users_staff_public', '*', q => q.eq('role', 'staff').eq('is_active', true), 'staff_id')),
      fetchAllRows(buildScoped('learners_students', '*', q => q.eq('academic_term', activeTermCode), 'student_id')),
      fetchAllRows(buildScoped('learners_public', '*', null, 'public_id')),
      fetchAllRows(buildScoped('learning_records', 'learner_type, learner_ref_id, cert_drive_url, record_mode, unit_id, subdistrict_id', q => q.eq('term_id', activeTermId), 'record_id'))
    ]);

    // สร้าง Map นับใบรับรองและคอร์สเรียนจบรายบุคคล
    const recAgg = {};
    (recRes.data || []).forEach(r => {
      const gKey = r.learner_type === 'staff'
        ? 'staff'
        : (r.learner_type === 'public' ? 'public' : 'student');
      const k = `${gKey}_${r.learner_ref_id}`;
      if (!recAgg[k]) recAgg[k] = { certs: 0, courses: 0 };
      if (r.record_mode === 'course_completed') recAgg[k].courses++;
      if (r.cert_drive_url && r.cert_drive_url.trim() !== '') recAgg[k].certs++;
    });

    const unitMap = {};
    allUnits.forEach(u => { unitMap[u.unit_id] = u; });
    const subMap = {};
    allSubdistricts.forEach(s => { subMap[s.subdistrict_id] = s; });

    const normalizePerson = (row, groupKey) => {
      const refId = groupKey === 'staff' ? row.staff_id : (groupKey === 'student' ? row.student_id : row.public_id);
      const agg = recAgg[`${groupKey}_${refId}`] || { certs: 0, courses: 0 };
      const u = unitMap[row.unit_id];
      const s = subMap[row.subdistrict_id];
      const used = isAipassRegistered(row);

      let roleText = '';
      if (groupKey === 'staff') {
        roleText = row.position || 'บุคลากร';
      } else if (groupKey === 'student') {
        const subLbl = s ? s.subdistrict_name : '';
        roleText = `${row.education_level || '-'}${subLbl ? ' · ' + subLbl : ''}`;
      } else {
        const occ = row.occupation_other || row.occupation_type || 'ประชาชนทั่วไป';
        const subLbl = s ? s.subdistrict_name : '';
        roleText = `${occ}${subLbl ? ' · ' + subLbl : ''}`;
      }

      return {
        refId,
        groupKey,
        fullName: row.full_name || 'ผู้ไม่ประสงค์ออกนาม',
        roleText,
        position: row.position || '',
        educationLevel: row.education_level || '',
        occupation: row.occupation_other || row.occupation_type || '',
        unitId: row.unit_id || null,
        unitCode: u ? u.unit_code : '',
        unitName: u ? u.unit_name : 'ไม่ระบุหน่วยงาน',
        subdistrictId: row.subdistrict_id || null,
        subdistrictName: s ? s.subdistrict_name : '',
        isUsed: used,
        score: used ? Number(row.aipass_score || 0) : 0,
        certs: used ? Math.max(Number(row.aipass_certs || 0), agg.certs) : agg.certs,
        courses: used ? Math.max(Number(row.aipass_courses || 0), agg.courses) : agg.courses,
        lessons: used ? Number(row.aipass_lessons || 0) : 0,
        raw: row
      };
    };

    individualReportState.datasets = {
      staff: (stfRes.data || []).map(r => normalizePerson(r, 'staff')),
      student: (stuRes.data || []).map(r => normalizePerson(r, 'student')),
      public: (pubRes.data || []).map(r => normalizePerson(r, 'public'))
    };

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('ind-cnt-staff', individualReportState.datasets.staff.length.toLocaleString());
    setTxt('ind-cnt-student', individualReportState.datasets.student.length.toLocaleString());
    setTxt('ind-cnt-public', individualReportState.datasets.public.length.toLocaleString());
    setTxt('indUpdatedAt', new Date().toLocaleString('th-TH', { dateStyle: 'long', timeStyle: 'short' }));

    const lockPill = document.getElementById('ind-lock-pill');
    if (lockPill) {
      if (!access.isLocked) {
        lockPill.textContent = 'สิทธิ์ระดับจังหวัด: ดูรายบุคคลได้ทั้ง 9 หน่วยงาน';
      } else if (access.roleLevel === 'subdistrict') {
        const sb = subMap[access.lockedSubId];
        lockPill.textContent = `🔒 ล็อกเฉพาะพื้นที่: ${sb ? sb.subdistrict_name : 'ศกร.ระดับตำบลของตนเอง'}`;
      } else {
        const uo = unitMap[access.lockedUnitId];
        lockPill.textContent = `🔒 ล็อกเฉพาะพื้นที่: ${uo ? uo.unit_name : 'อำเภอของตนเอง'} (รวมทุกตำบลในสังกัด)`;
      }
    }

    switchIndividualGroup(individualReportState.group, true);
    lucide.createIcons();
  } catch (err) {
    console.error('Individual report load error:', err);
  }
}

function populateIndividualSubdistricts() {
  const access = getUserAccessScope();
  const uSel = document.getElementById('ind-unit');
  const sSel = document.getElementById('ind-sub');
  if (!sSel) return;

  const uVal = uSel ? uSel.value : '';
  if (!access.canSelectSub && access.lockedSubId) {
    const ownSub = allSubdistricts.find(s => String(s.subdistrict_id) === String(access.lockedSubId));
    sSel.innerHTML = ownSub
      ? `<option value="${ownSub.subdistrict_id}">${ownSub.subdistrict_name}</option>`
      : '<option value="">ศกร.ระดับตำบลของตนเอง</option>';
    sSel.value = access.lockedSubId;
    sSel.disabled = true;
    return;
  }

  if (!uVal) {
    sSel.innerHTML = '<option value="">ทุก ศกร.ระดับตำบล (เลือกอำเภอก่อน)</option>';
    sSel.value = '';
    sSel.disabled = true;
    return;
  }

  const subs = allSubdistricts.filter(s => String(s.unit_id) === String(uVal));
  if (!subs.length) {
    sSel.innerHTML = '<option value="">สำนักงานจังหวัด (ไม่มีตำบลในสังกัด)</option>';
    sSel.value = '';
    sSel.disabled = true;
    return;
  }

  const prevS = sSel.value;
  sSel.innerHTML = '<option value="">ทุก ศกร.ระดับตำบลในอำเภอนี้</option>' +
    subs.map(s => `<option value="${s.subdistrict_id}">${s.subdistrict_name}</option>`).join('') +
    '<option value="__none__">ประจำสำนักงาน (ไม่ระบุตำบล)</option>';
  sSel.value = subs.some(s => String(s.subdistrict_id) === String(prevS)) ? prevS : '';
  sSel.disabled = !access.canSelectSub;
}

function onIndividualUnitChange() {
  individualReportState.limit = 100;
  populateIndividualSubdistricts();
  renderIndividualTable();
}

function switchIndividualGroup(groupKey, keepLimit = false) {
  if (!INDIVIDUAL_GROUP_META[groupKey]) return;
  individualReportState.group = groupKey;
  if (!keepLimit) individualReportState.limit = 100;

  const meta = INDIVIDUAL_GROUP_META[groupKey];
  ['staff', 'student', 'public'].forEach(k => {
    const btn = document.getElementById(`ind-tab-${k}`);
    if (btn) btn.classList.toggle('active', k === groupKey);
  });

  const lvlWrap = document.getElementById('ind-level-wrap');
  const searchWrap = document.getElementById('ind-search-wrap');
  if (lvlWrap) lvlWrap.classList.toggle('hidden', groupKey !== 'student');
  if (searchWrap) {
    searchWrap.classList.toggle('lg:col-span-2', groupKey !== 'student');
    searchWrap.classList.toggle('lg:col-span-1', groupKey === 'student');
  }

  const roleCol = document.getElementById('ind-col-role');
  const grpCntCol = document.getElementById('ind-col-group-count');
  const thead1 = document.getElementById('ind-thead-row1');
  const tfoot = document.getElementById('ind-tfoot');
  if (roleCol) roleCol.textContent = meta.roleCol;
  if (grpCntCol) grpCntCol.textContent = meta.countHeader;
  if (thead1) thead1.className = `bg-gradient-to-r ${meta.theadGrad} text-white text-center`;
  if (tfoot) tfoot.className = `bg-gradient-to-r ${meta.tfootGrad} text-white font-bold`;

  renderIndividualTable();
}

function getFilteredIndividualRows(groupKey = individualReportState.group, overrideUnitId = null) {
  const list = individualReportState.datasets[groupKey] || [];
  const uVal = overrideUnitId !== null ? String(overrideUnitId) : (document.getElementById('ind-unit')?.value || '');
  const sVal = overrideUnitId !== null ? '' : (document.getElementById('ind-sub')?.value || '');
  const lvlVal = groupKey === 'student' ? (document.getElementById('ind-level')?.value || '') : '';
  const usageVal = document.getElementById('ind-usage')?.value || '';
  const sortVal = document.getElementById('ind-sort')?.value || 'default';
  const kw = (document.getElementById('ind-search')?.value || '').toLowerCase().trim();

  let filtered = list.filter(r => {
    if (uVal && String(r.unitId) !== String(uVal)) return false;
    if (sVal) {
      if (sVal === '__none__') { if (r.subdistrictId) return false; }
      else if (String(r.subdistrictId) !== String(sVal)) return false;
    }
    if (lvlVal && r.educationLevel !== lvlVal) return false;
    if (usageVal === 'used' && !r.isUsed) return false;
    if (usageVal === 'unused' && r.isUsed) return false;
    if (kw) {
      const hay = `${r.fullName} ${r.roleText} ${r.unitName} ${r.subdistrictName}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  if (sortVal === 'score_desc') {
    filtered = [...filtered].sort((a, b) => b.score - a.score || b.courses - a.courses);
  } else if (sortVal === 'courses_desc') {
    filtered = [...filtered].sort((a, b) => b.courses - a.courses || b.score - a.score);
  } else if (sortVal === 'name_asc') {
    filtered = [...filtered].sort((a, b) => a.fullName.localeCompare(b.fullName, 'th'));
  }

  return filtered;
}

function loadMoreIndividualRows(addCount) {
  individualReportState.limit += addCount;
  renderIndividualTable();
}

function renderIndividualTable() {
  const groupKey = individualReportState.group;
  const meta = INDIVIDUAL_GROUP_META[groupKey];
  const filtered = getFilteredIndividualRows(groupKey);
  individualReportState.lastFiltered = filtered;

  const uVal = document.getElementById('ind-unit')?.value || '';
  const sVal = document.getElementById('ind-sub')?.value || '';
  const uObj = allUnits.find(u => String(u.unit_id) === String(uVal));
  const sObj = allSubdistricts.find(s => String(s.subdistrict_id) === String(sVal));
  const areaTitle = sObj
    ? `${sObj.subdistrict_name} (${uObj ? uObj.unit_name : ''})`
    : (uObj ? uObj.unit_name : 'จังหวัดลำพูน (ทั้ง 9 หน่วยงาน)');
  const showUnitSubtext = !uVal;

  // คำนวณยอดรวมทั้งหมด
  let totUsed = 0, totUnused = 0, totScore = 0, maxScore = 0, totCerts = 0, totCourses = 0, totLessons = 0;
  filtered.forEach(r => {
    if (r.isUsed) totUsed++; else totUnused++;
    totScore += r.score;
    if (r.score > maxScore) maxScore = r.score;
    totCerts += r.certs;
    totCourses += r.courses;
    totLessons += r.lessons;
  });
  const totPeople = filtered.length;
  const usedPct = totPeople > 0 ? ((totUsed / totPeople) * 100).toFixed(1) : '0.0';

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt('indTableTitle', `รายงานรายบุคคลแพลตฟอร์ม Ai Pass — ${meta.label} (${areaTitle})`);
  setTxt('indTableCountBadge', `${totPeople.toLocaleString()} คน`);

  setTxt('ind-kpi-total', totPeople.toLocaleString());
  setTxt('ind-kpi-used', totUsed.toLocaleString());
  setTxt('ind-kpi-used-pct', `(${usedPct}%)`);
  setTxt('ind-kpi-unused', totUnused.toLocaleString());
  setTxt('ind-kpi-score', totScore.toLocaleString());
  setTxt('ind-kpi-maxscore', maxScore.toLocaleString());
  setTxt('ind-kpi-certs', totCerts.toLocaleString());
  setTxt('ind-kpi-courses', totCourses.toLocaleString());
  setTxt('ind-kpi-lessons', totLessons.toLocaleString());

  setTxt('ind-tot-people', totPeople.toLocaleString());
  setTxt('ind-tot-used', totUsed.toLocaleString());
  setTxt('ind-tot-unused', totUnused.toLocaleString());
  setTxt('ind-tot-score', totScore.toLocaleString());
  setTxt('ind-tot-certs', totCerts.toLocaleString());
  setTxt('ind-tot-courses', totCourses.toLocaleString());
  setTxt('ind-tot-lessons', totLessons.toLocaleString());

  const tbody = document.getElementById('individualTableBody');
  const pagBar = document.getElementById('ind-pagination-bar');
  const showInfo = document.getElementById('ind-showing-info');
  const showActions = !!currentUser;
  const colActTh = document.getElementById('ind-col-actions');
  const colActPad = document.getElementById('ind-tot-actions-pad');
  if (colActTh) colActTh.classList.toggle('hidden', !showActions);
  if (colActPad) colActPad.classList.toggle('hidden', !showActions);
  const colSpan = showActions ? 10 : 9;
  if (!tbody) return;

  if (!canViewPersonalNames()) {
    tbody.innerHTML = renderPdpaLockRowHtml(colSpan, 'รายชื่อรายบุคคล');
    if (pagBar) pagBar.classList.add('hidden');
    return;
  }

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="${colSpan}" class="text-center py-8 text-[#6E7B75]">ไม่พบรายชื่อที่ตรงกับเงื่อนไขที่เลือก</td></tr>`;
    if (pagBar) pagBar.classList.add('hidden');
    return;
  }

  const visible = filtered.slice(0, individualReportState.limit);
  tbody.innerHTML = visible.map((r, i) => {
    const subLine = showUnitSubtext
      ? `<p class="text-[10px] text-[#6E7B75] mt-0.5">${r.unitName}${r.subdistrictName ? ' · ' + r.subdistrictName : ''}</p>`
      : (groupKey === 'staff' && r.subdistrictName ? `<p class="text-[10px] text-[#3D7A68] mt-0.5">${r.subdistrictName}</p>` : '');
    const canEdit = canManagePersonRecord(groupKey, r);
    const canDel = canDeletePersonRecord(groupKey, r);
    const actCell = showActions
      ? `<td class="no-print px-2 py-2 text-center border-l border-[#EEF4F1] whitespace-nowrap">
           ${canEdit ? `<button type="button" onclick="editPersonRecord('${groupKey}', ${r.refId})" class="px-2 py-1 rounded-lg bg-[#FFF9EB] border border-[#FAE5B4] text-[#9E6B1E] text-[11px] font-medium hover:bg-[#FCECC4]">แก้ไข</button>` : ''}
           ${canDel ? `<button type="button" onclick="deletePersonRecord('${groupKey}', ${r.refId})" class="ml-1 px-2 py-1 rounded-lg bg-[#FFF2EE] border border-[#FBD8CE] text-[#B55039] text-[11px] font-medium hover:bg-[#FDE4DC]">ลบ</button>` : ''}
         </td>`
      : '';
    return `
      <tr class="hover:bg-[#FAFDFB] transition">
        <td class="px-2.5 py-2 text-center text-[#6E7B75] tabular-nums border-r border-[#EEF4F1]">${i + 1}</td>
        <td class="px-3.5 py-2 font-medium text-[#2F3633] border-r border-[#EEF4F1]">${r.fullName}</td>
        <td class="px-3.5 py-2 text-[#4A5550] border-r border-[#D4E6DF]">
          <span>${r.roleText}</span>
          ${subLine}
        </td>
        <td class="px-2.5 py-2 text-center font-bold text-[#186A4D] border-r border-[#EEF4F1]">${r.isUsed ? '/' : ''}</td>
        <td class="px-2.5 py-2 text-center font-bold text-[#B55039] border-r border-[#D4E6DF]">${r.isUsed ? '' : '/'}</td>
        <td class="px-3 py-2 text-right font-semibold text-[#1D5142] tabular-nums border-r border-[#D4E6DF]">${r.isUsed ? r.score.toLocaleString() : '0'}</td>
        <td class="px-2.5 py-2 text-center text-[#5B4196] font-medium tabular-nums border-r border-[#EEF4F1]">${r.certs.toLocaleString()}</td>
        <td class="px-2.5 py-2 text-center font-semibold text-[#2C5C4E] tabular-nums border-r border-[#EEF4F1]">${r.courses.toLocaleString()}</td>
        <td class="px-2.5 py-2 text-center text-[#4A5550] tabular-nums">${r.lessons.toLocaleString()}</td>
        ${actCell}
      </tr>
    `;
  }).join('');

  if (pagBar && showInfo) {
    const hasMore = filtered.length > visible.length;
    pagBar.classList.toggle('hidden', !hasMore);
    showInfo.textContent = `กำลังแสดง ${visible.length.toLocaleString()} จากทั้งหมด ${filtered.length.toLocaleString()} รายชื่อ`;
  }
}

function buildIndividualWorksheet(rows, groupKey, includeUnitCol = false) {
  const meta = INDIVIDUAL_GROUP_META[groupKey];
  let totUsed = 0, totUnused = 0, totScore = 0, totCerts = 0, totCourses = 0, totLessons = 0;
  rows.forEach(r => {
    if (r.isUsed) totUsed++; else totUnused++;
    totScore += r.score;
    totCerts += r.certs;
    totCourses += r.courses;
    totLessons += r.lessons;
  });

  if (includeUnitCol) {
    const aoa = [
      ['ลำดับที่', 'ชื่อ - สกุล', meta.roleCol, 'หน่วยงาน / สังกัด', 'Ai Pass', '', '', '', '', ''],
      ['', '', '', '', meta.countHeader, '', 'คะแนน', 'จำนวน', '', ''],
      ['', '', '', '', 'เข้าใช้', 'ยังไม่เข้าใช้', '', 'ใบรับรอง', 'คอร์ส', 'บทเรียน'],
      ...rows.map((r, i) => [
        i + 1,
        r.fullName,
        r.roleText,
        `${r.unitName}${r.subdistrictName ? ' (' + r.subdistrictName + ')' : ''}`,
        r.isUsed ? '/' : '',
        r.isUsed ? '' : '/',
        r.score,
        r.certs,
        r.courses,
        r.lessons
      ]),
      ['รวมทั้งสิ้น', `${rows.length} คน`, '', '', totUsed, totUnused, totScore, totCerts, totCourses, totLessons]
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const lastR = aoa.length - 1;
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 2, c: 0 } },
      { s: { r: 0, c: 1 }, e: { r: 2, c: 1 } },
      { s: { r: 0, c: 2 }, e: { r: 2, c: 2 } },
      { s: { r: 0, c: 3 }, e: { r: 2, c: 3 } },
      { s: { r: 0, c: 4 }, e: { r: 0, c: 9 } },
      { s: { r: 1, c: 4 }, e: { r: 1, c: 5 } },
      { s: { r: 1, c: 6 }, e: { r: 2, c: 6 } },
      { s: { r: 1, c: 7 }, e: { r: 1, c: 9 } },
      { s: { r: lastR, c: 0 }, e: { r: lastR, c: 3 } }
    ];
    ws['!cols'] = [{ wch: 9 }, { wch: 30 }, { wch: 32 }, { wch: 32 }, { wch: 10 }, { wch: 13 }, { wch: 12 }, { wch: 11 }, { wch: 10 }, { wch: 11 }];
    return ws;
  }

  // Exact 9-column format matching the reference screenshot
  const aoa = [
    ['ลำดับที่', 'ชื่อ - สกุล', meta.roleCol, 'Ai Pass', '', '', '', '', ''],
    ['', '', '', meta.countHeader, '', 'คะแนน', 'จำนวน', '', ''],
    ['', '', '', 'เข้าใช้', 'ยังไม่เข้าใช้', '', 'ใบรับรอง', 'คอร์ส', 'บทเรียน'],
    ...rows.map((r, i) => [
      i + 1,
      r.fullName,
      r.roleText,
      r.isUsed ? '/' : '',
      r.isUsed ? '' : '/',
      r.score,
      r.certs,
      r.courses,
      r.lessons
    ]),
    ['รวมทั้งสิ้น', `${rows.length} คน`, '', totUsed, totUnused, totScore, totCerts, totCourses, totLessons]
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const lastR = aoa.length - 1;
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 2, c: 0 } },
    { s: { r: 0, c: 1 }, e: { r: 2, c: 1 } },
    { s: { r: 0, c: 2 }, e: { r: 2, c: 2 } },
    { s: { r: 0, c: 3 }, e: { r: 0, c: 8 } },
    { s: { r: 1, c: 3 }, e: { r: 1, c: 4 } },
    { s: { r: 1, c: 5 }, e: { r: 2, c: 5 } },
    { s: { r: 1, c: 6 }, e: { r: 1, c: 8 } },
    { s: { r: lastR, c: 0 }, e: { r: lastR, c: 2 } }
  ];
  ws['!cols'] = [{ wch: 9 }, { wch: 30 }, { wch: 34 }, { wch: 10 }, { wch: 13 }, { wch: 12 }, { wch: 11 }, { wch: 10 }, { wch: 11 }];
  return ws;
}

function getIndividualAreaSlug() {
  const uVal = document.getElementById('ind-unit')?.value || '';
  const sVal = document.getElementById('ind-sub')?.value || '';
  const uObj = allUnits.find(u => String(u.unit_id) === String(uVal));
  const sObj = allSubdistricts.find(s => String(s.subdistrict_id) === String(sVal));
  if (sObj) return sObj.subdistrict_name.replace(/\s+/g, '_');
  if (uObj) return uObj.unit_code || uObj.unit_name.replace(/\s+/g, '_');
  return 'ทั้งจังหวัดลำพูน';
}

function exportIndividualTableExcel() {
  if (!canViewPersonalNames()) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ (PDPA)', text: 'กรุณาเข้าสู่ระบบก่อนส่งออกหรือพิมพ์รายชื่อรายบุคคล', confirmButtonColor: '#3D7A68' });
    return;
  }
  const groupKey = individualReportState.group;
  const meta = INDIVIDUAL_GROUP_META[groupKey];
  const rows = individualReportState.lastFiltered || [];
  if (!rows.length) {
    Swal.fire('ไม่พบข้อมูล', 'ไม่มีรายชื่อในตารางสำหรับส่งออก Excel', 'info');
    return;
  }
  const uVal = document.getElementById('ind-unit')?.value || '';
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, buildIndividualWorksheet(rows, groupKey, !uVal), meta.sheetName);
  XLSX.writeFile(wb, `รายงานรายบุคคล_AiPass_${meta.label}_${getIndividualAreaSlug()}_${activeTermCode.replace('/', '-')}.xlsx`);
}

function exportIndividualAll3GroupsExcel() {
  if (!canViewPersonalNames()) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ (PDPA)', text: 'กรุณาเข้าสู่ระบบก่อนส่งออกหรือพิมพ์รายชื่อรายบุคคล', confirmButtonColor: '#3D7A68' });
    return;
  }
  const uVal = document.getElementById('ind-unit')?.value || '';
  const wb = XLSX.utils.book_new();
  let added = 0;
  ['staff', 'student', 'public'].forEach(g => {
    const rows = getFilteredIndividualRows(g);
    XLSX.utils.book_append_sheet(wb, buildIndividualWorksheet(rows, g, !uVal), INDIVIDUAL_GROUP_META[g].sheetName);
    added += rows.length;
  });
  if (!added) {
    Swal.fire('ไม่พบข้อมูล', 'ยังไม่มีรายชื่อในขอบเขตพื้นที่ที่เลือก', 'info');
    return;
  }
  XLSX.writeFile(wb, `รายงานรายบุคคล_AiPass_ครบ3กลุ่ม_${getIndividualAreaSlug()}_${activeTermCode.replace('/', '-')}.xlsx`);
}

function exportIndividual9UnitsExcel() {
  if (!canViewPersonalNames()) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ (PDPA)', text: 'กรุณาเข้าสู่ระบบก่อนส่งออกหรือพิมพ์รายชื่อรายบุคคล', confirmButtonColor: '#3D7A68' });
    return;
  }
  const access = getUserAccessScope();
  if (access.isLocked) return;
  const groupKey = individualReportState.group;
  const meta = INDIVIDUAL_GROUP_META[groupKey];
  const ordered = getOrdered9Units();
  const wb = XLSX.utils.book_new();

  // ชีตที่ 1: รวมทั้งจังหวัด
  const allRows = getFilteredIndividualRows(groupKey, '');
  XLSX.utils.book_append_sheet(wb, buildIndividualWorksheet(allRows, groupKey, true), 'รวมทั้งจังหวัด');

  // ชีตที่ 2-10: แยกทีละหน่วยงาน (9 แห่ง) ตรงตามรูปแบบ 9 คอลัมน์ในภาพตัวอย่าง
  ordered.forEach(u => {
    const uRows = getFilteredIndividualRows(groupKey, u.unit_id);
    const shortName = (u.unit_type === 'province' ? 'สนง_สกร_จังหวัด' : u.unit_name.replace('สกร.ระดับอำเภอ', 'อ_'))
      .replace(/[\\\/?*[\]:]/g, '')
      .slice(0, 31);
    XLSX.utils.book_append_sheet(wb, buildIndividualWorksheet(uRows, groupKey, false), shortName);
  });

  XLSX.writeFile(wb, `รายงานรายบุคคล_AiPass_${meta.label}_แยก9หน่วยงาน_${activeTermCode.replace('/', '-')}.xlsx`);
}

async function saveIndividualTableAsImage() {
  if (!canViewPersonalNames()) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ (PDPA)', text: 'กรุณาเข้าสู่ระบบก่อนส่งออกหรือพิมพ์รายชื่อรายบุคคล', confirmButtonColor: '#3D7A68' });
    return;
  }
  const area = document.getElementById('individualCaptureArea');
  if (!area || typeof html2canvas === 'undefined') {
    Swal.fire('ไม่สามารถบันทึกภาพได้', 'กรุณารีเฟรชหน้าเว็บแล้วลองใหม่อีกครั้ง', 'warning');
    return;
  }
  const meta = INDIVIDUAL_GROUP_META[individualReportState.group];
  Swal.fire({ title: 'กำลังสร้างรูปภาพตารางรายบุคคล...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const canvas = await html2canvas(area, { scale: 2, backgroundColor: '#FFFFFF', useCORS: true });
    const link = document.createElement('a');
    link.download = `รายงานรายบุคคล_AiPass_${meta.label}_${getIndividualAreaSlug()}_${activeTermCode.replace('/', '-')}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    Swal.close();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'บันทึกรูปภาพไม่สำเร็จ', text: err.message });
  }
}

function printIndividualReport() {
  if (!canViewPersonalNames()) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ (PDPA)', text: 'กรุณาเข้าสู่ระบบก่อนส่งออกหรือพิมพ์รายชื่อรายบุคคล', confirmButtonColor: '#3D7A68' });
    return;
  }
  const prevLimit = individualReportState.limit;
  if (individualReportState.lastFiltered.length > prevLimit) {
    individualReportState.limit = individualReportState.lastFiltered.length;
    renderIndividualTable();
  }
  window.print();
}

// ======================== PAGE 1B: DUAL-TRACK INFOGRAPHIC (1 PAGE) ========================
async function loadInfographicPage() {
  try {
    syncScopeControlsToUser();
    const scope = getActiveDashboardScope();

    const [stfRes, stuRes, pubRes, recRes] = await Promise.all([
      fetchAllRows(() => db.from('v_users_staff_public').select('*').eq('role', 'staff').eq('is_active', true)),
      fetchAllRows(() => db.from('learners_students').select('*').eq('academic_term', activeTermCode)),
      fetchAllRows(() => db.from('learners_public').select('*')),
      fetchAllRows(() => db.from('learning_records').select('unit_id, subdistrict_id, record_mode').eq('term_id', activeTermId))
    ]);

    const matchesScope = (row) => {
      if (scope.unitId && String(row.unit_id) !== String(scope.unitId)) return false;
      if (scope.subdistrictId && String(row.subdistrict_id) !== String(scope.subdistrictId)) return false;
      return true;
    };

    const allStf = (stfRes.data || []).filter(matchesScope);
    const allStu = (stuRes.data || []).filter(matchesScope);
    const allPub = (pubRes.data || []).filter(matchesScope);
    const scopedRecs = (recRes.data || []).filter(matchesScope);

    const stfStu = [...allStf.map(r => ({ ...r, _g: 'staff' })), ...allStu.map(r => ({ ...r, _g: 'student' }))];
    const allCombined = [...stfStu, ...allPub.map(r => ({ ...r, _g: 'public' }))];

    const sStf = calcGroupUnifiedStats(allStf, 'staff');
    const sStu = calcGroupUnifiedStats(allStu, 'student');
    const sPub = calcGroupUnifiedStats(allPub, 'public');

    const totalAll = allCombined.length;
    const totalCourses = scopedRecs.filter(r => r.record_mode === 'course_completed').length;
    const totalScore = allCombined.reduce((s, r) => s + Number(r.aipass_score || 0), 0);
    const totalLessons = allCombined.reduce((s, r) => s + Number(r.aipass_lessons || 0), 0);

    const tG = sStf.tierGreen + sStu.tierGreen + sPub.tierGreen;
    const tB = sStf.tierBlue + sStu.tierBlue + sPub.tierBlue;
    const tY = sStf.tierYellow + sStu.tierYellow + sPub.tierYellow;
    const tR = sStf.tierRed + sStu.tierRed + sPub.tierRed;
    const tGr = sStf.tierGray + sStu.tierGray + sPub.tierGray;
    const eligibleAll = Math.max(0, totalAll - tGr);

    const badgeEl = document.getElementById('info-scope-badge');
    if (badgeEl) {
      badgeEl.textContent = scope.level === 'province'
        ? 'สำนักงานส่งเสริมการเรียนรู้ประจำจังหวัดลำพูน (ทั้งจังหวัด)'
        : (scope.level === 'district' ? `${scope.label} (ภาพรวมระดับอำเภอ)` : `${scope.label} · ${scope.unitObj ? scope.unitObj.unit_name : ''}`);
    }

    // Header & Zone 1
    document.getElementById('info-updated-at').textContent = new Date().toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
    document.getElementById('info-hero-total').textContent = totalAll.toLocaleString();
    document.getElementById('info-hero-active-pct').textContent = eligibleAll > 0 ? `${((tG / eligibleAll) * 100).toFixed(1)}%` : '0.0%';
    document.getElementById('info-z1-aipass').textContent = `${(sStf.aipassAnyReg + sStu.aipassAnyReg + sPub.aipassAnyReg).toLocaleString()} คน`;
    document.getElementById('info-z1-gemini').textContent = `${(sStf.gemYes + sStu.gemYes + sPub.gemYes).toLocaleString()} คน`;
    document.getElementById('info-z1-score').textContent = formatScoreShort(totalScore);
    document.getElementById('info-z1-lessons').textContent = totalLessons.toLocaleString();
    document.getElementById('info-z1-courses').textContent = totalCourses.toLocaleString();

    document.getElementById('info-bar-g-txt').textContent = `${tG} (${totalAll ? ((tG / totalAll) * 100).toFixed(0) : 0}%)`;
    document.getElementById('info-bar-b-txt').textContent = `${tB} (${totalAll ? ((tB / totalAll) * 100).toFixed(0) : 0}%)`;
    document.getElementById('info-bar-y-txt').textContent = `${tY} (${totalAll ? ((tY / totalAll) * 100).toFixed(0) : 0}%)`;
    document.getElementById('info-bar-r-txt').textContent = `${tR} (${totalAll ? ((tR / totalAll) * 100).toFixed(0) : 0}%)`;
    const barGrTxt = document.getElementById('info-bar-gr-txt');
    const barGrEl = document.getElementById('info-bar-gr');
    if (barGrTxt) barGrTxt.textContent = `${tGr} (${totalAll ? ((tGr / totalAll) * 100).toFixed(0) : 0}%)`;
    if (totalAll > 0) {
      document.getElementById('info-bar-g').style.width = `${(tG / totalAll) * 100}%`;
      document.getElementById('info-bar-b').style.width = `${(tB / totalAll) * 100}%`;
      document.getElementById('info-bar-y').style.width = `${(tY / totalAll) * 100}%`;
      document.getElementById('info-bar-r').style.width = `${(tR / totalAll) * 100}%`;
      if (barGrEl) barGrEl.style.width = `${(tGr / totalAll) * 100}%`;
    }

    // Zone 2: Staff + Student (DOLE LD Track)
    const z2Denom = sStf.total + sStu.total;
    const z2DoleReg = sStf.doleReg + sStu.doleReg;
    const z2C4 = sStf.doleReady + sStu.doleReady;
    const z2Skipped = sStf.doleSkipped + sStu.doleSkipped;
    const z2Partial = sStf.dolePartial + sStu.dolePartial;
    const z2Score1000 = sStf.score1000Plus + sStu.score1000Plus;

    document.getElementById('info-z2-dole-pct').textContent = z2Denom > 0 ? `${((z2DoleReg / z2Denom) * 100).toFixed(1)}%` : '0%';
    document.getElementById('info-z2-dole-sub').textContent = `${z2DoleReg.toLocaleString()} / ${z2Denom.toLocaleString()} คน`;
    document.getElementById('info-z2-c4-pct').textContent = z2Denom > 0 ? `${((z2C4 / z2Denom) * 100).toFixed(1)}%` : '0%';
    document.getElementById('info-z2-c4-sub').textContent = `${z2C4.toLocaleString()} คน`;
    document.getElementById('info-z2-1000-pct').textContent = z2Denom > 0 ? `${((z2Score1000 / z2Denom) * 100).toFixed(1)}%` : '0%';
    document.getElementById('info-z2-1000-sub').textContent = `${z2Score1000.toLocaleString()} คน (พร้อมรับสิทธิ์)`;
    document.getElementById('info-z2-risk-cnt').textContent = (z2Skipped + z2Partial).toLocaleString();
    document.getElementById('info-z2-risk-sub').textContent = `กดข้าม ${z2Skipped} · ไม่ครบ ${z2Partial}`;

    const renderMiniBar = (label, count, denom, colorClass) => {
      const p = denom > 0 ? ((count / denom) * 100).toFixed(1) : '0.0';
      return `
        <div class="space-y-1">
          <div class="flex justify-between text-[11px]"><span class="text-[#2F3633]">${label}</span><span class="font-semibold text-[#2C5C4E]">${count.toLocaleString()} คน (${p}%)</span></div>
          <div class="w-full h-2 bg-[#F2EFE9] rounded-full overflow-hidden"><div class="h-full ${colorClass} rounded-full" style="width:${p}%"></div></div>
        </div>
      `;
    };

    document.getElementById('info-z2-aipass-bars').innerHTML = [
      renderMiniBar('สมัครและยืนยันตัวตน TH AI Passport แล้ว', sStf.aipassVerified + sStu.aipassVerified, z2Denom, 'bg-[#34D399]'),
      renderMiniBar('ยินยอมสมัครผ่าน DOLE LD แล้ว (รอเปิดบัญชี)', sStf.aipassViaDole + sStu.aipassViaDole, z2Denom, 'bg-[#60A5FA]'),
      renderMiniBar('ยังไม่ได้สมัคร TH AI Passport', sStf.aipassNotReg + sStu.aipassNotReg, z2Denom, 'bg-[#F87171]'),
      renderMiniBar('ไม่เข้าเกณฑ์สมัคร (อายุต่ำกว่า 15 ปี / คนต่างด้าว)', sStf.aipassIneligible + sStu.aipassIneligible, z2Denom, 'bg-[#94A3B8]')
    ].join('');

    document.getElementById('info-z2-gemini-bars').innerHTML = [
      renderMiniBar('ได้รับสิทธิ์และเข้าใช้งานแล้ว', sStf.gemActive + sStu.gemActive, z2Denom, 'bg-[#34D399]'),
      renderMiniBar('กดยืนยันรับสิทธิ์แล้ว (รอเข้าใช้งาน)', sStf.gemPending + sStu.gemPending, z2Denom, 'bg-[#60A5FA]'),
      renderMiniBar('สมัคร Ai Pass แล้ว กำลังเก็บคะแนนครบ 1,000 คะแนน เพื่อกดรับสิทธิ์', sStf.gemCollecting + sStu.gemCollecting, z2Denom, 'bg-[#FBBF24]'),
      renderMiniBar('รอเปิดบัญชี TH AI Passport (ยังไม่สามารถเก็บคะแนน/รับสิทธิ์ได้)', sStf.gemWaitingAccount + sStu.gemWaitingAccount, z2Denom, 'bg-[#38BDF8]'),
      renderMiniBar('ยังไม่ได้รับสิทธิ์', sStf.gemNotReg + sStu.gemNotReg, z2Denom, 'bg-[#F87171]'),
      renderMiniBar('ไม่เข้าเกณฑ์รับสิทธิ์ (อายุต่ำกว่า 15 ปี / คนต่างด้าว)', sStf.gemIneligible + sStu.gemIneligible, z2Denom, 'bg-[#94A3B8]')
    ].join('');

    // Zone 3: Public Track
    const pubTotal = sPub.total;
    const chTeacher = allPub.filter(x => x.citizen_channel === 'teacher_support').length;
    const chLib = allPub.filter(x => x.citizen_channel === 'library_center').length;
    const chSelf = allPub.filter(x => x.citizen_channel === 'self_media').length;

    document.getElementById('info-z3-total').textContent = pubTotal.toLocaleString();
    document.getElementById('info-z3-1000-pct').textContent = pubTotal > 0 ? `${((sPub.score1000Plus / pubTotal) * 100).toFixed(1)}%` : '0%';
    document.getElementById('info-z3-1000-sub').textContent = `${sPub.score1000Plus.toLocaleString()} คน (พร้อมรับ Gemini)`;
    document.getElementById('info-z3-teacher-pct').textContent = pubTotal > 0 ? `${((chTeacher / pubTotal) * 100).toFixed(1)}%` : '0%';
    document.getElementById('info-z3-teacher-sub').textContent = `${chTeacher.toLocaleString()} คน`;

    document.getElementById('info-z3-channel-bars').innerHTML = [
      renderMiniBar('ครู ศกร.ระดับตำบล หรือ สกร.ระดับอำเภอ แนะนำ/อบรม', chTeacher, pubTotal, 'bg-[#8B5CF6]'),
      renderMiniBar('ห้องสมุดประชาชน / ศูนย์การเรียนรู้', chLib, pubTotal, 'bg-[#60A5FA]'),
      renderMiniBar('สมัครและเรียนรู้ด้วยตนเองผ่านสื่อประชาสัมพันธ์', chSelf, pubTotal, 'bg-[#34D399]')
    ].join('');

    const z3DistTitle = document.getElementById('info-z3-dist-title');
    if (scope.level === 'province') {
      if (z3DistTitle) z3DistTitle.textContent = 'จำนวนประชาชนที่ลงทะเบียนแยกรายอำเภอ';
      const distUnits = allUnits.filter(u => u.unit_type === 'district');
      document.getElementById('info-z3-district-list').innerHTML = distUnits.map(u => {
        const cnt = allPub.filter(x => x.unit_id === u.unit_id).length;
        return `<div class="flex items-center justify-between px-3 py-1.5 rounded-xl bg-white border border-[#EAE4DC]"><span class="truncate text-[#4A5550]">${u.unit_name.replace('สกร.ระดับอำเภอ', 'อ.')}</span><strong class="text-[#6649AD] shrink-0">${cnt} คน</strong></div>`;
      }).join('');
    } else if (scope.level === 'district') {
      if (z3DistTitle) z3DistTitle.textContent = `จำนวนประชาชนที่ลงทะเบียนแยกราย ศกร.ระดับตำบล (${scope.label})`;
      const distSubs = allSubdistricts.filter(s => String(s.unit_id) === String(scope.unitId));
      document.getElementById('info-z3-district-list').innerHTML = distSubs.map(s => {
        const cnt = allPub.filter(x => String(x.subdistrict_id) === String(s.subdistrict_id)).length;
        return `<div class="flex items-center justify-between px-3 py-1.5 rounded-xl bg-white border border-[#EAE4DC]"><span class="truncate text-[#4A5550]">${s.subdistrict_name}</span><strong class="text-[#6649AD] shrink-0">${cnt} คน</strong></div>`;
      }).join('') || '<p class="text-[#6E7B75] col-span-2">ไม่มีตำบลในสังกัด</p>';
    } else {
      if (z3DistTitle) z3DistTitle.textContent = `จำนวนประชาชนในพื้นที่ (${scope.label})`;
      document.getElementById('info-z3-district-list').innerHTML = `<div class="col-span-2 flex items-center justify-between px-3 py-2 rounded-xl bg-white border border-[#EAE4DC]"><span class="text-[#4A5550]">${scope.label}</span><strong class="text-[#6649AD]">${pubTotal.toLocaleString()} คน</strong></div>`;
    }

    // Zone 4 Left: Ranking adapts to scope (Province -> 9 units | District -> Tambons | Subdistrict -> 3 groups)
    const medals = ['🥇', '🥈', '🥉'];
    const z4RankTitle = document.getElementById('info-z4-rank-title');
    let rankRows = [];
    if (scope.level === 'province') {
      if (z4RankTitle) z4RankTitle.textContent = 'อันดับหน่วยงานที่มีความสมบูรณ์ครบทั้ง 3 ระบบสูงสุด (DOLE LD + AiPASS + Gemini)';
      rankRows = allUnits.map(u => {
        const st1 = calcGroupUnifiedStats(allStf.filter(x => x.unit_id === u.unit_id), 'staff');
        const st2 = calcGroupUnifiedStats(allStu.filter(x => x.unit_id === u.unit_id), 'student');
        const st3 = calcGroupUnifiedStats(allPub.filter(x => x.unit_id === u.unit_id), 'public');
        const tot = Math.max(0, (st1.total + st2.total + st3.total) - (st1.tierGray + st2.tierGray + st3.tierGray));
        const green = st1.tierGreen + st2.tierGreen + st3.tierGreen;
        return { name: u.unit_name, total: tot, green, pct: tot > 0 ? (green / tot) * 100 : 0 };
      }).sort((a, b) => b.pct - a.pct || b.green - a.green);
    } else if (scope.level === 'district') {
      if (z4RankTitle) z4RankTitle.textContent = `อันดับ ศกร.ระดับตำบลที่มีความสมบูรณ์ครบทั้ง 3 ระบบสูงสุด (${scope.label})`;
      const distSubs = allSubdistricts.filter(s => String(s.unit_id) === String(scope.unitId));
      rankRows = distSubs.map(s => {
        const st1 = calcGroupUnifiedStats(allStf.filter(x => String(x.subdistrict_id) === String(s.subdistrict_id)), 'staff');
        const st2 = calcGroupUnifiedStats(allStu.filter(x => String(x.subdistrict_id) === String(s.subdistrict_id)), 'student');
        const st3 = calcGroupUnifiedStats(allPub.filter(x => String(x.subdistrict_id) === String(s.subdistrict_id)), 'public');
        const tot = Math.max(0, (st1.total + st2.total + st3.total) - (st1.tierGray + st2.tierGray + st3.tierGray));
        const green = st1.tierGreen + st2.tierGreen + st3.tierGreen;
        return { name: s.subdistrict_name, total: tot, green, pct: tot > 0 ? (green / tot) * 100 : 0 };
      }).sort((a, b) => b.pct - a.pct || b.green - a.green);
    } else {
      if (z4RankTitle) z4RankTitle.textContent = `ความสมบูรณ์ครบทั้ง 3 ระบบแยกตามกลุ่มเป้าหมาย (${scope.label})`;
      rankRows = [
        { name: 'บุคลากร', total: sStf.total, green: sStf.tierGreen, pct: sStf.total > 0 ? (sStf.tierGreen / sStf.total) * 100 : 0 },
        { name: 'นักศึกษา (เฉพาะผู้เข้าเกณฑ์)', total: Math.max(0, sStu.total - sStu.tierGray), green: sStu.tierGreen, pct: (sStu.total - sStu.tierGray) > 0 ? (sStu.tierGreen / (sStu.total - sStu.tierGray)) * 100 : 0 },
        { name: 'ประชาชนทั่วไป', total: sPub.total, green: sPub.tierGreen, pct: sPub.total > 0 ? (sPub.tierGreen / sPub.total) * 100 : 0 }
      ];
    }

    document.getElementById('info-z4-ranking').innerHTML = rankRows.map((r, i) => `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-6 text-center font-bold">${medals[i] || (i + 1)}</span>
          <span class="font-medium text-[#2F3633] truncate">${r.name}</span>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <span class="text-[11px] text-[#6E7B75]">${r.green}/${r.total} คน</span>
          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#EEFAF5] text-[#277358]">${r.pct.toFixed(1)}%</span>
        </div>
      </div>
    `).join('');

    // Zone 4 Right: Bottleneck Analysis
    const flagCounts = {};
    allCombined.forEach(r => {
      const flags = parseJsonArrayField(r.issue_flags);
      flags.forEach(f => {
        if (f === 'email_valid') return;
        flagCounts[f] = (flagCounts[f] || 0) + 1;
      });
    });
    const sortedFlags = Object.entries(flagCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const bnBox = document.getElementById('info-z4-bottlenecks');
    if (!sortedFlags.length) {
      bnBox.innerHTML = `
        <div class="p-4 rounded-2xl bg-[#EEFAF5]/70 border border-[#C6ECDC] text-center text-[#277358]">
          <p class="font-semibold">ยังไม่พบรายการอุปสรรคที่บันทึกเข้ามาในพื้นที่นี้</p>
          <p class="text-[11px] text-[#558A76] mt-1">เมื่อบุคลากร นักศึกษา หรือประชาชนระบุอุปสรรคในข้อ 4 ระบบจะสรุปอันดับปัญหาให้อัตโนมัติ</p>
        </div>
      `;
    } else {
      const maxBn = Math.max(1, sortedFlags[0][1]);
      bnBox.innerHTML = sortedFlags.map(([key, cnt], i) => `
        <div class="p-2.5 rounded-xl bg-[#FFF2EE]/60 border border-[#FBD8CE] space-y-1">
          <div class="flex items-center justify-between gap-2">
            <span class="font-medium text-[#7A3525]">อันดับ ${i + 1}: ${ISSUE_FLAG_LABELS[key] || key}</span>
            <span class="font-bold text-[#B55039] shrink-0">${cnt.toLocaleString()} ราย</span>
          </div>
          <div class="w-full h-1.5 bg-white rounded-full overflow-hidden"><div class="h-full bg-[#E07A5F] rounded-full" style="width:${Math.round((cnt / maxBn) * 100)}%"></div></div>
        </div>
      `).join('');
    }
    lucide.createIcons();
  } catch (err) {
    console.error('Infographic load error:', err);
  }
}

// ======================== LIVE GROUP REPORTS (STAFF / STUDENT / PUBLIC) ========================
function getDoleCombinedBadgeHtml(row, groupType) {
  if (groupType === 'public') {
    const ch = row.citizen_channel;
    const chLabel = CITIZEN_CHANNEL_LABELS[ch] || 'ไม่ระบุช่องทาง';
    return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#F5F1FF] text-[#6649AD] border border-[#DFD4FC]">${chLabel}</span>`;
  }
  const dole = getEffectiveDoleStatus(row, groupType);
  const consent = getEffectiveDoleConsent(row, groupType);
  const missing = parseJsonArrayField(row.dole_missing_consents);

  if (dole === 'not_registered') return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#FFF2EE] text-[#B55039] border border-[#FBD8CE]">ยังไม่สมัคร DOLE LD</span>';
  if (dole === 'under_15') return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-500">อายุ < 15 ปี</span>';
  if (dole === 'registered_previously') return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#EEFAF5] text-[#277358] border border-[#C6ECDC] font-medium">สมัคร DOLE LD เดิมแล้ว</span>';
  if (dole === 'registered_gcode_foreign') return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] font-medium">DOLE LD · G-Code (ต่างด้าว)</span>';

  const dTag = 'ThaID ใหม่';
  if (consent === 'consented_all_4') {
    return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#EEFAF5] text-[#277358] border border-[#C6ECDC] font-medium">${dTag} · ครบ 4 ข้อ</span>`;
  }
  if (consent === 'consented_partial') {
    const missTxt = missing.length ? ` (ขาดข้อ ${missing.join(',')})` : '';
    return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#FFF9EB] text-[#A87010] border border-[#FAE5B4]">${dTag} · ไม่ครบ${missTxt}</span>`;
  }
  if (consent === 'skipped') {
    return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#FEE2E2] text-[#991B1B] border border-[#FCA5A5] font-semibold">⚠ กดข้ามขั้นตอนนี้</span>`;
  }
  return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#F0F7FF] text-[#3568A3] border border-[#D4E6FF]">${dTag} · รอตรวจสอบ</span>`;
}

function getAipassBadgeHtml(row) {
  const st = getEffectiveAipassStatus(row);
  const map = {
    registered: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#EEFAF5] text-[#277358] border border-[#C6ECDC] font-medium">ยืนยันตัวตนแล้ว</span>',
    via_dole_ld: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#F0F7FF] text-[#3568A3] border border-[#D4E6FF]">รอเปิดผ่าน DOLE LD</span>',
    account_unverified: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#FFF9EB] text-[#A87010] border border-[#FAE5B4]">สมัครแล้ว รอยืนยัน</span>',
    not_registered: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#FFF2EE] text-[#B55039] border border-[#FBD8CE]">ยังไม่สมัคร</span>',
    under_15: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-600 border border-gray-200">อายุ < 15 ปี (ไม่เข้าเกณฑ์)</span>',
    foreign_ineligible: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-600 border border-gray-200">คนต่างด้าว (ไม่เข้าเกณฑ์)</span>'
  };
  return map[st] || map.not_registered;
}

function getGeminiBadgeHtml(st, groupType) {
  const pendingTxt = groupType === 'public' ? 'ครบ 1,000 รอเปิดสิทธิ์' : 'ยืนยันแล้ว รอเข้าใช้';
  const map = {
    active: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#EEFAF5] text-[#277358] border border-[#C6ECDC] font-semibold">เข้าใช้งานแล้ว</span>',
    pending_activation: `<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#F0F7FF] text-[#3568A3] border border-[#D4E6FF] font-medium">${pendingTxt}</span>`,
    collecting_points: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#FFF9EB] text-[#A87010] border border-[#FAE5B4]">เก็บครบ 1,000 เพื่อกดรับสิทธิ์</span>',
    waiting_aipass_account: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE]">🔒 รอเปิดบัญชี AiPASS ก่อน</span>',
    under_15_ineligible: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-600 border border-gray-200">อายุ < 15 ปี (ไม่ได้รับสิทธิ์)</span>',
    foreign_ineligible: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-600 border border-gray-200">คนต่างด้าว (ไม่ได้รับสิทธิ์)</span>',
    not_registered: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-[#FFF2EE] text-[#B55039] border border-[#FBD8CE]">ยังไม่ได้รับสิทธิ์</span>'
  };
  return map[st] || map.not_registered;
}

function getStatusTextThai(kind, val, groupType = 'staff') {
  const dict = {
    dole: {
      NOT_APPLICABLE: 'NOT_APPLICABLE (กลุ่มประชาชนไม่เข้าข่าย DOLE LD)',
      registered_new: 'สมัคร DOLE LD ใหม่ด้วย ThaID เรียบร้อยแล้ว',
      registered_previously: 'สมัคร DOLE LD ไปก่อนหน้านี้เรียบร้อยแล้ว',
      registered_gcode_foreign: 'มีชื่อในระบบ DOLE LD ผ่านสถานศึกษา / รหัส G-Code (คนต่างด้าว / ไม่มีสัญชาติไทย)',
      under_15: 'อายุต่ำกว่า 15 ปี',
      not_registered: 'ยังไม่ได้สมัคร DOLE LD'
    },
    consent: {
      NOT_APPLICABLE: 'NOT_APPLICABLE',
      consented_all_4: 'กดยินยอมครบทั้ง 4 ข้อเรียบร้อยแล้ว',
      consented_partial: 'กดยินยอมไม่ครบทั้ง 4 ข้อ',
      skipped: 'กดปุ่ม "ข้ามขั้นตอนนี้"',
      unsure: 'ยังไม่แน่ใจ / ยังไม่ได้ล็อกอินกลับไปตรวจสอบ'
    },
    aipass: {
      registered: 'สมัครและยืนยันตัวตน TH AI Passport แล้ว',
      via_dole_ld: 'ยินยอมสมัครผ่าน DOLE LD แล้ว (รอเปิดบัญชี)',
      account_unverified: 'สมัครบัญชีแล้ว แต่ยังไม่ได้ยืนยันตัวตน / ยังไม่เริ่มเรียน',
      not_registered: 'ยังไม่ได้สมัคร TH AI Passport',
      under_15: 'อายุต่ำกว่า 15 ปี (ไม่เข้าเกณฑ์การสมัคร)',
      foreign_ineligible: 'คนต่างด้าว / ไม่มีสัญชาติไทย (ไม่เข้าเกณฑ์การสมัคร)'
    },
    gemini: {
      active: 'ได้รับสิทธิ์และเข้าใช้งานแล้ว',
      pending_activation: groupType === 'public' ? 'เก็บคะแนนครบ 1,000 คะแนนแล้ว (กดยืนยัน/รอเปิดสิทธิ์)' : 'กดยืนยันรับสิทธิ์แล้ว (รอเข้าใช้งาน)',
      collecting_points: 'สมัคร Ai Pass แล้ว กำลังเก็บคะแนนครบ 1,000 คะแนน เพื่อกดรับสิทธิ์',
      waiting_aipass_account: 'รอเปิดบัญชี TH AI Passport ก่อน (ยังไม่สามารถเก็บคะแนน/รับสิทธิ์ได้)',
      under_15_ineligible: 'ไม่ได้รับสิทธิ์ (อายุต่ำกว่า 15 ปี ไม่เข้าเกณฑ์การสมัคร)',
      foreign_ineligible: 'ไม่ได้รับสิทธิ์ (คนต่างด้าว / ไม่มีสัญชาติไทย ไม่เข้าเกณฑ์การสมัคร)',
      not_registered: 'ยังไม่ได้รับสิทธิ์'
    }
  };
  return (dict[kind] && dict[kind][val]) || '-';
}

function populateGroupReportSubdistricts(groupType) {
  const access = getUserAccessScope();
  const unitSel = document.getElementById(`rep-${groupType}-unit`);
  const subSel = document.getElementById(`rep-${groupType}-sub`);
  if (!subSel) return;

  const uVal = unitSel ? unitSel.value : '';
  if (!access.canSelectSub && access.lockedSubId) {
    const ownSub = allSubdistricts.find(s => String(s.subdistrict_id) === String(access.lockedSubId));
    subSel.innerHTML = ownSub
      ? `<option value="${ownSub.subdistrict_id}">${ownSub.subdistrict_name}</option>`
      : '<option value="">ศกร.ระดับตำบลของตนเอง</option>';
    subSel.value = access.lockedSubId;
    subSel.disabled = true;
    return;
  }

  if (!uVal) {
    subSel.innerHTML = '<option value="">ทุก ศกร.ระดับตำบล</option>';
    subSel.value = '';
    subSel.disabled = !access.canSelectSub;
    return;
  }

  const subs = allSubdistricts.filter(s => String(s.unit_id) === String(uVal));
  if (!subs.length) {
    subSel.innerHTML = '<option value="">ไม่มีตำบลในสังกัด</option>';
    subSel.value = '';
    subSel.disabled = true;
    return;
  }
  subSel.innerHTML = '<option value="">ทุก ศกร.ระดับตำบล</option>' +
    subs.map(s => `<option value="${s.subdistrict_id}">${s.subdistrict_name}</option>`).join('') +
    '<option value="__none__">ไม่ระบุ ศกร.ระดับตำบล</option>';
  subSel.disabled = !access.canSelectSub;
}

function onGroupReportUnitChange(groupType) {
  populateGroupReportSubdistricts(groupType);
  renderGroupReportTable(groupType);
}

async function loadGroupReportList(groupType) {
  try {
    const access = getUserAccessScope();
    applyFormScopeLocks();

    const res = await fetchAllRows(() => {
      let query;
      if (groupType === 'staff') {
        query = db.from('v_users_staff_public').select('*').eq('role', 'staff').eq('is_active', true).order('staff_id', { ascending: false });
      } else if (groupType === 'student') {
        query = db.from('learners_students').select('*').eq('academic_term', activeTermCode).order('student_id', { ascending: false });
      } else {
        query = db.from('learners_public').select('*').order('public_id', { ascending: false });
      }
      if (access.isLocked && access.lockedUnitId) query = query.eq('unit_id', parseInt(access.lockedUnitId));
      if (access.isLocked && access.lockedSubId) query = query.eq('subdistrict_id', parseInt(access.lockedSubId));
      return query;
    });
    const data = res.data || [];
    groupReportCache[groupType] = data;

    // ล็อก Dropdown ตัวกรองอำเภอ/ตำบลตามสิทธิ์
    const unitSel = document.getElementById(`rep-${groupType}-unit`);
    if (unitSel) {
      if (!access.canSelectUnit && access.lockedUnitId) {
        const ownUnit = allUnits.find(u => String(u.unit_id) === String(access.lockedUnitId));
        unitSel.innerHTML = ownUnit
          ? `<option value="${ownUnit.unit_id}">${ownUnit.unit_name}</option>`
          : '<option value="">หน่วยงานของตนเอง</option>';
        unitSel.value = access.lockedUnitId;
        unitSel.disabled = true;
      } else {
        unitSel.disabled = false;
      }
    }
    populateGroupReportSubdistricts(groupType);

    const st = calcGroupUnifiedStats(data, groupType);
    document.getElementById(`rep-${groupType}-total`).textContent = `${st.total.toLocaleString()} คน`;
    document.getElementById(`rep-${groupType}-dole`).textContent = groupType === 'public'
      ? `${st.score1000Plus.toLocaleString()} คน`
      : `${st.doleReady.toLocaleString()} คน`;
    document.getElementById(`rep-${groupType}-aipass`).textContent = `${st.aipassAnyReg.toLocaleString()} คน`;
    document.getElementById(`rep-${groupType}-gemini`).textContent = `${st.gemYes.toLocaleString()} คน`;

    renderGroupReportTable(groupType);
  } catch (err) {
    console.error(`Load report list (${groupType}) error:`, err);
  }
}

function getFilteredGroupRows(groupType) {
  const rows = groupReportCache[groupType] || [];
  const kw = (document.getElementById(`rep-${groupType}-search`)?.value || '').toLowerCase().trim();
  const unitVal = document.getElementById(`rep-${groupType}-unit`)?.value || '';
  const subVal = document.getElementById(`rep-${groupType}-sub`)?.value || '';
  const tierVal = document.getElementById(`rep-${groupType}-tier`)?.value || '';
  const gemVal = document.getElementById(`rep-${groupType}-gem`)?.value || '';
  const levelVal = groupType === 'student' ? (document.getElementById('rep-student-level')?.value || '') : '';

  return rows.filter(r => {
    if (unitVal && String(r.unit_id) !== String(unitVal)) return false;
    if (subVal) {
      if (subVal === '__none__') { if (r.subdistrict_id) return false; }
      else if (String(r.subdistrict_id) !== String(subVal)) return false;
    }
    if (tierVal && classifyRecordStatus4Color(r, groupType) !== tierVal) return false;
    if (gemVal && getEffectiveGeminiStatus(r, groupType) !== gemVal) return false;
    if (levelVal && r.education_level !== levelVal) return false;
    if (kw) {
      const searchableName = (!canViewPersonalNames() && groupType === 'staff')
        ? formatFirstNameOnly(r.full_name)
        : (r.full_name || '');
      const hay = `${searchableName} ${r.position || ''} ${r.staff_category || ''} ${r.occupation_type || ''} ${r.occupation_other || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

function renderGroupReportTable(groupType) {
  const tbody = document.getElementById(`rep-${groupType}-tbody`);
  if (!tbody) return;
  const filtered = getFilteredGroupRows(groupType);

  const isGuestStaffView = !canViewPersonalNames() && groupType === 'staff';
  if (!canViewPersonalNames() && groupType !== 'staff') {
    tbody.innerHTML = renderPdpaLockRowHtml(9, 'รายชื่อผู้รายงาน');
    return;
  }
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center py-6 text-[#6E7B75]">ยังไม่มีข้อมูลที่ตรงกับเงื่อนไขการค้นหา</td></tr>';
    return;
  }

  const staffGuestBannerRow = isGuestStaffView
    ? `<tr class="bg-[#FEF7E6]/80">
         <td colspan="9" class="px-3 py-2 text-[11px] text-[#855A18]">
           <div class="flex flex-wrap items-center justify-between gap-2">
             <span>🔒 แสดงเฉพาะชื่อ (ไม่แสดงนามสกุล) ตามหลัก PDPA — เข้าสู่ระบบเพื่อดูชื่อ-สกุลเต็ม แก้ไข หรือส่งออก Excel</span>
             <button type="button" onclick="openLoginModal()" class="px-2.5 py-1 rounded-lg bg-[#3D7A68] text-white text-[11px] font-medium hover:bg-[#2C5C4E]">เข้าสู่ระบบ</button>
           </div>
         </td>
       </tr>`
    : '';

  tbody.innerHTML = staffGuestBannerRow + filtered.slice(0, 200).map((r, i) => {
    const refId = groupType === 'staff' ? r.staff_id : (groupType === 'student' ? r.student_id : r.public_id);
    const unit = allUnits.find(u => u.unit_id === r.unit_id);
    const sub = allSubdistricts.find(s => s.subdistrict_id === r.subdistrict_id);
    const unitLabel = (unit ? unit.unit_name : '-') + (sub ? `<br><span class="text-[10px] text-[#6E7B75]">${sub.subdistrict_name}</span>` : '');
    const tier = classifyRecordStatus4Color(r, groupType);
    const flags = parseJsonArrayField(r.issue_flags).filter(f => f !== 'email_valid');
    const flagNote = flags.length ? `<p class="text-[10px] text-[#B55039] mt-0.5">อุปสรรค: ${flags.map(f => ISSUE_FLAG_LABELS[f] || f).join(', ')}</p>` : '';
    const canEdit = canManagePersonRecord(groupType, r);
    const canDel = canDeletePersonRecord(groupType, r);

    let primaryCol = '';
    if (groupType === 'staff') {
      const staffDispName = isGuestStaffView ? formatFirstNameOnly(r.full_name) : (r.full_name || '-');
      primaryCol = `<p class="font-medium text-[#2F3633]">${staffDispName}</p><p class="text-[10px] text-[#6E7B75]">${r.position || '-'} · ${r.staff_category || '-'}</p>${flagNote}`;
    } else if (groupType === 'student') {
      primaryCol = `<p class="font-medium text-[#2F3633]">${r.full_name || '-'}</p><span class="inline-block mt-0.5 px-2 py-0.5 rounded-md bg-[#FAF8F5] border border-[#EAE4DC] text-[10px] text-[#4A5550]">${r.education_level || '-'}</span>${flagNote}`;
    } else {
      const occ = r.occupation_other || r.occupation_type || '-';
      primaryCol = `<p class="font-medium text-[#2F3633]">${r.full_name || 'ผู้ไม่ประสงค์ออกนาม'}</p><p class="text-[10px] text-[#6E7B75]">${r.gender || '-'} · ${r.age || '-'} ปี · ${occ}</p>${flagNote}`;
    }

    return `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 text-center text-[#6E7B75]">${i + 1}</td>
        <td class="px-3 py-2.5">${primaryCol}</td>
        <td class="px-3 py-2.5 text-[#4A5550]">${unitLabel}</td>
        <td class="px-3 py-2.5 text-center">${getTierBadgeHtml(tier)}</td>
        <td class="px-3 py-2.5 text-center">${getDoleCombinedBadgeHtml(r, groupType)}</td>
        <td class="px-3 py-2.5 text-center">${getAipassBadgeHtml(r)}</td>
        <td class="px-3 py-2.5 text-center">${getGeminiBadgeHtml(getEffectiveGeminiStatus(r, groupType), groupType)}</td>
        <td class="px-3 py-2.5 text-right text-[#4A5550]">
          <span class="font-semibold">${Number(r.aipass_score || 0).toLocaleString()}</span> คะแนน
          ${getEffectiveAipassStatus(r) === 'registered' && Number(r.aipass_score || 0) >= 1000 && ['collecting_points', 'not_registered'].includes(getEffectiveGeminiStatus(r, groupType)) ? '<br><span class="inline-block px-1.5 py-0.5 rounded bg-[#ECFDF5] text-[#047857] text-[10px] font-semibold">ครบ 1,000 พร้อมกดรับสิทธิ์</span>' : ''}
          <br><span class="text-[10px] text-[#6E7B75]">${Number(r.aipass_certs || 0)} ใบ · ${Number(r.aipass_courses || 0)} คอร์ส · ${Number(r.aipass_lessons || 0).toLocaleString()} บท</span>
        </td>
        <td class="px-2.5 py-2.5 text-center whitespace-nowrap">
          ${canEdit ? `<button type="button" onclick="editPersonRecord('${groupType}', ${refId})" class="px-2 py-1 rounded-lg bg-[#FFF9EB] border border-[#FAE5B4] text-[#9E6B1E] text-[11px] font-medium hover:bg-[#FCECC4]">แก้ไข</button>` : '<span class="text-gray-300">-</span>'}
          ${canDel ? `<button type="button" onclick="deletePersonRecord('${groupType}', ${refId})" class="ml-1 px-2 py-1 rounded-lg bg-[#FFF2EE] border border-[#FBD8CE] text-[#B55039] text-[11px] font-medium hover:bg-[#FDE4DC]">ลบ</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

function exportGroupReportExcel(groupType) {
  if (!canViewPersonalNames()) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ (PDPA)', text: 'กรุณาเข้าสู่ระบบก่อนส่งออกรายชื่อบุคคล', confirmButtonColor: '#3D7A68' });
    return;
  }
  const filtered = getFilteredGroupRows(groupType);
  if (!filtered.length) {
    Swal.fire('ไม่พบข้อมูล', 'ยังไม่มีข้อมูลสำหรับส่งออกในกลุ่มนี้', 'info');
    return;
  }
  const labelMap = { staff: 'บุคลากร', student: 'นักศึกษา', public: 'ประชาชนทั่วไป' };
  const rows = filtered.map((r, i) => {
    const unit = allUnits.find(u => u.unit_id === r.unit_id);
    const sub = allSubdistricts.find(s => s.subdistrict_id === r.subdistrict_id);
    const tier = classifyRecordStatus4Color(r, groupType);
    const dole = getEffectiveDoleStatus(r, groupType);
    const consent = getEffectiveDoleConsent(r, groupType);
    const missing = parseJsonArrayField(r.dole_missing_consents);
    const flags = parseJsonArrayField(r.issue_flags);

    const base = { 'ลำดับ': i + 1, 'ชื่อ-สกุล / ชื่ออ้างอิง': r.full_name || '-' };
    if (groupType === 'staff') {
      base['ตำแหน่ง'] = r.position || '-';
      base['ประเภทบุคลากร'] = r.staff_category || '-';
    } else if (groupType === 'student') {
      base['ระดับชั้น'] = r.education_level || '-';
      base['ภาคเรียน'] = r.academic_term || activeTermCode;
    } else {
      base['เพศ'] = r.gender || '-';
      base['อายุ'] = r.age || '-';
      base['อาชีพ'] = r.occupation_other || r.occupation_type || '-';
      base['ช่องทางการเข้าร่วม'] = CITIZEN_CHANNEL_LABELS[r.citizen_channel] || '-';
    }
    base['หน่วยงาน/อำเภอ'] = unit ? unit.unit_name : '-';
    base['ตำบล/หน่วยย่อย'] = sub ? sub.subdistrict_name : '-';
    base['ระดับสถานะ 4 สี'] = getTierTextThai(tier);
    base['การสมัคร DOLE LD'] = getStatusTextThai('dole', dole, groupType);
    base['สถานะยินยอม 4 ข้อ DOLE LD'] = dole === 'registered_previously' ? 'ไม่ต้องตอบ (สมัคร DOLE LD เดิมแล้ว)' : (dole === 'registered_gcode_foreign' ? 'ไม่ต้องตอบ (รหัส G-Code คนต่างด้าว)' : getStatusTextThai('consent', consent, groupType));
    if (groupType !== 'public') base['ข้อที่ยังไม่ได้ยินยอม'] = missing.length ? `ข้อ ${missing.join(', ')}` : '-';
    base['สถานะ TH AI Passport'] = getStatusTextThai('aipass', getEffectiveAipassStatus(r), groupType);
    const effGem = getEffectiveGeminiStatus(r, groupType);
    base['สถานะ Google Gemini Enterprise'] = getStatusTextThai('gemini', effGem, groupType);
    base['อุปสรรค/ข้อตรวจสอบ'] = flags.length ? flags.map(f => ISSUE_FLAG_LABELS[f] || f).join(' | ') : '-';
    base['คะแนนสะสม AiPass'] = Number(r.aipass_score || 0);
    const effAip = getEffectiveAipassStatus(r);
    base['เกณฑ์ 1,000 คะแนน'] = effGem === 'waiting_aipass_account'
      ? 'รอเปิดบัญชี AiPASS ก่อน'
      : (effAip === 'foreign_ineligible'
          ? 'คนต่างด้าว / ไม่มีสัญชาติไทย (ไม่เข้าเกณฑ์)'
          : (effAip === 'under_15'
              ? 'อายุต่ำกว่า 15 ปี (ไม่เข้าเกณฑ์)'
              : (effAip === 'not_registered'
                  ? 'ยังไม่สมัคร AiPASS'
                  : (effAip === 'account_unverified'
                      ? 'รอยืนยันตัวตน / ยังไม่เริ่มเรียน'
                      : ((Number(r.aipass_score || 0) >= 1000 || ['active', 'pending_activation'].includes(effGem)) ? 'ครบเกณฑ์ 1,000 คะแนนแล้ว' : 'ยังไม่ครบ 1,000 คะแนน')))));
    base['จำนวนบทเรียน'] = Number(r.aipass_lessons || 0);
    return base;
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `รายงาน_${labelMap[groupType]}`);
  XLSX.writeFile(wb, `รายงานสถานะ_DualTrack_${labelMap[groupType]}_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

// ======================== PAGE 2 & PAGE 1C: SUMMARY 9 UNITS (4 MODES: ALL / STAFF / STUDENT / PUBLIC) & DEDICATED INFOGRAPHIC ========================
const CANONICAL_9_UNITS = [
  { unit_id: -1, unit_code: 'P51', unit_name: 'สำนักงาน สกร.ประจำจังหวัดลำพูน', unit_type: 'province' },
  { unit_id: -2, unit_code: '5101', unit_name: 'สกร.ระดับอำเภอเมืองลำพูน', unit_type: 'district' },
  { unit_id: -3, unit_code: '5102', unit_name: 'สกร.ระดับอำเภอแม่ทา', unit_type: 'district' },
  { unit_id: -4, unit_code: '5103', unit_name: 'สกร.ระดับอำเภอบ้านโฮ่ง', unit_type: 'district' },
  { unit_id: -5, unit_code: '5104', unit_name: 'สกร.ระดับอำเภอลี้', unit_type: 'district' },
  { unit_id: -6, unit_code: '5105', unit_name: 'สกร.ระดับอำเภอทุ่งหัวช้าง', unit_type: 'district' },
  { unit_id: -7, unit_code: '5106', unit_name: 'สกร.ระดับอำเภอป่าซาง', unit_type: 'district' },
  { unit_id: -8, unit_code: '5107', unit_name: 'สกร.ระดับอำเภอบ้านธิ', unit_type: 'district' },
  { unit_id: -9, unit_code: '5108', unit_name: 'สกร.ระดับอำเภอเวียงหนองล่อง', unit_type: 'district' }
];

const DEFAULT_STAFF_TARGETS = {
  P51: 21,
  '5101': 30,
  '5102': 22,
  '5103': 10,
  '5104': 15,
  '5105': 12,
  '5106': 14,
  '5107': 6,
  '5108': 8
};

const AIPASS9_GROUP_META = {
  all: {
    key: 'all',
    shortName: 'รวมทั้ง 3 กลุ่ม',
    sheetName: 'รวมทั้ง3กลุ่ม',
    fileSlug: 'รวม3กลุ่ม',
    heroTitle: 'รายงานสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (รวมทั้ง 3 กลุ่มเป้าหมาย)',
    heroBadge: 'บุคลากร + นักศึกษา + ประชาชน · 9 หน่วยงานทั้งจังหวัด',
    cardTitle: 'ตารางสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (รวมทั้ง 3 กลุ่ม · 9 หน่วยงาน)',
    tableTitle: 'ตารางรายละเอียดผลการเรียนรู้แพลตฟอร์ม Ai Pass — รวมทั้ง 3 กลุ่ม (9 หน่วยงาน)',
    chartTitle: 'เปรียบเทียบคะแนนรวม Ai Pass แยกราย 9 หน่วยงาน (รวมทั้ง 3 กลุ่ม)',
    colGroupLabel: 'จำนวนผู้เข้าใช้ (รวม 3 กลุ่ม)',
    kpiUsedLabel: 'ผู้เข้าใช้รวม 3 กลุ่ม',
    usageLabel: 'อัตราเข้าใช้เทียบเป้าหมายรวม',
    targetNote: 'หมายเหตุ: เป้าหมายรวมคำนวณจาก เป้าหมายบุคลากร + เป้าหมายผู้เรียนสุทธิ (หักเรือนจำ) + เป้าหมายประชาชน (ถ้ากำหนด) | ช่อง "ยังไม่เข้าใช้" รวมยอดคงเหลือของกลุ่มที่มีเป้าหมาย',
    heroGrad: 'from-[#153E32] via-[#215C4B] to-[#327B66]',
    theadGrad: 'from-[#1D5142] via-[#286654] to-[#347864]',
    tfootGrad: 'from-[#1D5142] to-[#2A6856]',
    chartColors: ['#1D5142', '#3D7A68', '#5EA08C']
  },
  staff: {
    key: 'staff',
    shortName: 'บุคลากร',
    sheetName: 'บุคลากร',
    fileSlug: 'บุคลากร',
    heroTitle: 'รายงานสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (บุคลากร)',
    heroBadge: 'เฉพาะกลุ่มบุคลากร · 9 หน่วยงาน (รวมจังหวัด)',
    cardTitle: 'ตารางสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (บุคลากร 9 หน่วยงาน รวมจังหวัด)',
    tableTitle: 'ตารางรายละเอียดผลการเรียนรู้แพลตฟอร์ม Ai Pass — กลุ่มบุคลากร (9 หน่วยงาน)',
    chartTitle: 'เปรียบเทียบคะแนนรวม Ai Pass แยกราย 9 หน่วยงาน (กลุ่มบุคลากร)',
    colGroupLabel: 'จำนวนบุคลากร',
    kpiUsedLabel: 'บุคลากรเข้าใช้',
    usageLabel: 'อัตราการเข้าใช้งานบุคลากร',
    targetNote: 'หมายเหตุ: เป้าหมายบุคลากรตั้งต้น 138 คน (ขยายเพิ่มอัตโนมัติเมื่อบันทึกบุคลากรใหม่) ครอบคลุมสำนักงาน สกร.ประจำจังหวัดลำพูน และ สกร.ระดับอำเภอทั้ง 8 แห่ง (แอดมินจังหวัดปรับแก้ได้)',
    heroGrad: 'from-[#134E3A] via-[#1E6B52] to-[#2E8B6E]',
    theadGrad: 'from-[#1B5744] via-[#256E57] to-[#32856B]',
    tfootGrad: 'from-[#1B5744] to-[#277059]',
    chartColors: ['#1B5744', '#2F8569', '#56AA8E']
  },
  student: {
    key: 'student',
    shortName: 'นักศึกษา',
    sheetName: 'นักศึกษา',
    fileSlug: 'นักศึกษา',
    heroTitle: 'รายงานสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (นักศึกษา)',
    heroBadge: 'เฉพาะกลุ่มนักศึกษา (ประถม/ม.ต้น/ม.ปลาย/ปวช.) · ภาคเรียนปัจจุบัน',
    cardTitle: 'ตารางสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (นักศึกษา 9 หน่วยงาน)',
    tableTitle: 'ตารางรายละเอียดผลการเรียนรู้แพลตฟอร์ม Ai Pass — กลุ่มนักศึกษา (9 หน่วยงาน)',
    chartTitle: 'เปรียบเทียบคะแนนรวม Ai Pass แยกราย 9 หน่วยงาน (กลุ่มนักศึกษา)',
    colGroupLabel: 'จำนวนนักศึกษา',
    kpiUsedLabel: 'นักศึกษาเข้าใช้',
    usageLabel: 'อัตราการเข้าใช้งานนักศึกษา',
    targetNote: 'หมายเหตุ: เป้าหมายนักศึกษานำมาจากยอดจัดสรรภาคเรียนปัจจุบัน (หักกลุ่มเรือนจำจังหวัดลำพูนที่งดเก็บข้อมูลออกแล้ว)',
    heroGrad: 'from-[#7A3122] via-[#A14531] to-[#C65F46]',
    theadGrad: 'from-[#8A3927] via-[#A84A35] to-[#C25C45]',
    tfootGrad: 'from-[#8A3927] to-[#A84A35]',
    chartColors: ['#8A3927', '#C25C45', '#E08872']
  },
  public: {
    key: 'public',
    shortName: 'ประชาชนทั่วไป',
    sheetName: 'ประชาชน',
    fileSlug: 'ประชาชน',
    heroTitle: 'รายงานสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (ประชาชนทั่วไป)',
    heroBadge: 'เฉพาะกลุ่มประชาชนทั่วไป · 9 หน่วยงาน (เส้นทางตรง AiPASS)',
    cardTitle: 'ตารางสรุปผลการเรียนรู้แพลตฟอร์ม Ai Pass (ประชาชนทั่วไป 9 หน่วยงาน)',
    tableTitle: 'ตารางรายละเอียดผลการเรียนรู้แพลตฟอร์ม Ai Pass — กลุ่มประชาชนทั่วไป (9 หน่วยงาน)',
    chartTitle: 'เปรียบเทียบคะแนนรวม Ai Pass แยกราย 9 หน่วยงาน (กลุ่มประชาชนทั่วไป)',
    colGroupLabel: 'จำนวนประชาชน',
    kpiUsedLabel: 'ประชาชนเข้าใช้',
    usageLabel: 'สัดส่วนการเข้าใช้งานประชาชน',
    targetNote: 'หมายเหตุ: กลุ่มประชาชนทั่วไปเป็นการขยายผลสู่ชุมชน (หากไม่ได้กำหนดเป้าหมายรายอำเภอ ช่องเป้าหมายและยังไม่เข้าใช้จะแสดงเป็น 0)',
    heroGrad: 'from-[#3B2667] via-[#53388F] to-[#6E4EB5]',
    theadGrad: 'from-[#442D75] via-[#5B3E99] to-[#7455B8]',
    tfootGrad: 'from-[#442D75] to-[#5B3E99]',
    chartColors: ['#442D75', '#6B4DB0', '#967CD1']
  }
};

let activeAiPass9Group = 'all';
let aiPass9Datasets = {
  all: { rows: [], totals: { target: 0, used: 0, unused: 0, maxScore: 0, sumScore: 0, certs: 0, courses: 0, lessons: 0 } },
  staff: { rows: [], totals: { target: 0, used: 0, unused: 0, maxScore: 0, sumScore: 0, certs: 0, courses: 0, lessons: 0 } },
  student: { rows: [], totals: { target: 0, used: 0, unused: 0, maxScore: 0, sumScore: 0, certs: 0, courses: 0, lessons: 0 } },
  public: { rows: [], totals: { target: 0, used: 0, unused: 0, maxScore: 0, sumScore: 0, certs: 0, courses: 0, lessons: 0 } }
};
// คงตัวแปรเดิมเพื่อไม่กระทบส่วนอื่นที่อาจอ้างถึง
let aiPass9UnitRows = [];
let aiPass9UnitTotals = { target: 0, used: 0, unused: 0, maxScore: 0, sumScore: 0, certs: 0, courses: 0, lessons: 0 };
let aiPass9InfoChartInstance = null;

function getStaffTargetsMap() {
  const base = { ...DEFAULT_STAFF_TARGETS };
  try {
    const saved = localStorage.getItem('aipass_lpn_staff_targets');
    if (saved) Object.assign(base, JSON.parse(saved));
  } catch (e) {}
  // ค่าจากฐานข้อมูล master_units.target_staff มีลำดับความสำคัญสูงสุด (ซิงก์ทุกเครื่อง)
  (allUnits || []).forEach(u => {
    const code = String(u.unit_code || '');
    if (code && u.target_staff !== undefined && u.target_staff !== null && Number(u.target_staff) > 0) {
      base[code] = Number(u.target_staff);
    }
  });
  return base;
}

function getPublicTargetsMap() {
  const base = {};
  try {
    const saved = localStorage.getItem('aipass_lpn_public_targets');
    if (saved) Object.assign(base, JSON.parse(saved));
  } catch (e) {}
  (allUnits || []).forEach(u => {
    const code = String(u.unit_code || '');
    if (code && u.target_public !== undefined && u.target_public !== null && Number(u.target_public) > 0) {
      base[code] = Number(u.target_public);
    }
  });
  return base;
}

async function ensureMasterUnitsLoaded() {
  if (allUnits && allUnits.length > 0) return allUnits;
  try {
    const { data: units } = await db.from('master_units').select('*').order('unit_code');
    if (units && units.length > 0) {
      allUnits = units;
      return allUnits;
    }
  } catch (e) {
    console.warn('Could not load master_units, using fallback:', e.message);
  }
  return CANONICAL_9_UNITS;
}

function getOrdered9Units() {
  const source = (allUnits && allUnits.length > 0) ? allUnits : CANONICAL_9_UNITS;
  const isProvUnit = (u) => {
    const code = String(u.unit_code || '').toUpperCase();
    const type = String(u.unit_type || '').toLowerCase();
    const name = String(u.unit_name || '');
    return type === 'province' || code === 'P51' || code === '5100' || name.includes('ประจำจังหวัด');
  };
  const prov = source.filter(isProvUnit);
  const dists = source
    .filter(u => !isProvUnit(u))
    .sort((a, b) => String(a.unit_code || '').localeCompare(String(b.unit_code || '')));
  const combined = [...prov, ...dists];
  return combined.length > 0 ? combined : CANONICAL_9_UNITS;
}

function computeSingleGroup9UnitDataset(orderedUnits, personRows, recordRows, targetGetter) {
  let totTarget = 0, totUsed = 0, totUnused = 0, totMaxScore = 0, totSumScore = 0, totCerts = 0, totCourses = 0, totLessons = 0;
  let distNo = 0;

  const rows = orderedUnits.map(u => {
    const code = String(u.unit_code || '');
    const isProv = u.unit_type === 'province' || code.toUpperCase() === 'P51' || code === '5100' || String(u.unit_name || '').includes('ประจำจังหวัด');
    const seqNo = isProv ? '' : (++distNo);
    const uPeople = personRows.filter(p => p.unit_id === u.unit_id);
    const uUsedPeople = uPeople.filter(p => isAipassRegistered(p));
    const uRecs = recordRows.filter(r => r.unit_id === u.unit_id);

    const target = Math.max(0, Number(targetGetter(u, code, isProv, uPeople) || 0));
    const used = uUsedPeople.length;
    const unused = Math.max(0, target - used);
    const maxScore = uUsedPeople.reduce((m, s) => Math.max(m, Number(s.aipass_score || 0)), 0);
    const sumScore = uUsedPeople.reduce((sum, s) => sum + Number(s.aipass_score || 0), 0);
    const recByPerson = {};
    uRecs.forEach(r => {
      const pid = String(r.learner_ref_id || '');
      if (!recByPerson[pid]) recByPerson[pid] = { certs: 0, courses: 0 };
      if (r.cert_drive_url && r.cert_drive_url.trim() !== '') recByPerson[pid].certs++;
      if (r.record_mode === 'course_completed') recByPerson[pid].courses++;
    });
    const certs = uPeople.reduce((sum, p) => {
      const pid = String(p.staff_id || p.student_id || p.public_id || '');
      return sum + Math.max(Number(p.aipass_certs || 0), recByPerson[pid]?.certs || 0);
    }, 0);
    const courses = uPeople.reduce((sum, p) => {
      const pid = String(p.staff_id || p.student_id || p.public_id || '');
      return sum + Math.max(Number(p.aipass_courses || 0), recByPerson[pid]?.courses || 0);
    }, 0);
    const lessons = uUsedPeople.reduce((sum, s) => sum + Number(s.aipass_lessons || 0), 0);

    totTarget += target;
    totUsed += used;
    totUnused += unused;
    totMaxScore = Math.max(totMaxScore, maxScore);
    totSumScore += sumScore;
    totCerts += certs;
    totCourses += courses;
    totLessons += lessons;

    return {
      isProv,
      seqNo,
      unit_id: u.unit_id,
      unit_code: code,
      unit_name: isProv ? 'สำนักงาน สกร.ประจำจังหวัดลำพูน' : u.unit_name,
      target,
      used,
      unused,
      maxScore,
      sumScore,
      certs,
      courses,
      lessons
    };
  });

  return {
    rows,
    totals: {
      target: totTarget,
      used: totUsed,
      unused: totUnused,
      maxScore: totMaxScore,
      sumScore: totSumScore,
      certs: totCerts,
      courses: totCourses,
      lessons: totLessons
    }
  };
}

function buildAllAiPass9Datasets(allStaffRows, allStudentRows, allPublicRows, allRecordRows, reconRows) {
  const orderedUnits = getOrdered9Units();
  const staffTargetMap = getStaffTargetsMap();
  const publicTargetMap = getPublicTargetsMap();

  // แผนที่เป้าหมายนักศึกษาสุทธิ (หักเรือนจำ) แยกราย unit_id
  const stuTargetByUnit = {};
  (reconRows || []).forEach(r => {
    const net = Math.max(0, Number(r.target_total || 0) - Number(r.prison_total || 0));
    stuTargetByUnit[r.unit_id] = net;
  });

  const staffRecs = (allRecordRows || []).filter(r => r.learner_type === 'staff');
  const studentRecs = (allRecordRows || []).filter(r => ['student_primary', 'student_junior', 'student_senior', 'student_vocational'].includes(r.learner_type));
  const publicRecs = (allRecordRows || []).filter(r => r.learner_type === 'public');

  const dsStaff = computeSingleGroup9UnitDataset(
    orderedUnits,
    allStaffRows || [],
    staffRecs,
    (u, code, isProv, uPeople) => Math.max(Number(staffTargetMap[code] ?? 0), uPeople.length)
  );

  const dsStudent = computeSingleGroup9UnitDataset(
    orderedUnits,
    allStudentRows || [],
    studentRecs,
    (u, code, isProv) => isProv ? 0 : (stuTargetByUnit[u.unit_id] || 0)
  );

  const dsPublic = computeSingleGroup9UnitDataset(
    orderedUnits,
    allPublicRows || [],
    publicRecs,
    (u, code) => Number(publicTargetMap[code] || 0)
  );

  // รวมทั้ง 3 กลุ่ม แยกราย 9 หน่วยงาน
  let totTarget = 0, totUsed = 0, totUnused = 0, totMaxScore = 0, totSumScore = 0, totCerts = 0, totCourses = 0, totLessons = 0;
  const allRows = orderedUnits.map((u, idx) => {
    const a = dsStaff.rows[idx];
    const b = dsStudent.rows[idx];
    const c = dsPublic.rows[idx];

    const target = a.target + b.target + c.target;
    const used = a.used + b.used + c.used;
    const unused = a.unused + b.unused + c.unused;
    const maxScore = Math.max(a.maxScore, b.maxScore, c.maxScore);
    const sumScore = a.sumScore + b.sumScore + c.sumScore;
    const certs = a.certs + b.certs + c.certs;
    const courses = a.courses + b.courses + c.courses;
    const lessons = a.lessons + b.lessons + c.lessons;

    totTarget += target;
    totUsed += used;
    totUnused += unused;
    totMaxScore = Math.max(totMaxScore, maxScore);
    totSumScore += sumScore;
    totCerts += certs;
    totCourses += courses;
    totLessons += lessons;

    return {
      isProv: a.isProv,
      seqNo: a.seqNo,
      unit_id: a.unit_id,
      unit_code: a.unit_code,
      unit_name: a.unit_name,
      target,
      used,
      unused,
      maxScore,
      sumScore,
      certs,
      courses,
      lessons
    };
  });

  aiPass9Datasets = {
    all: {
      rows: allRows,
      totals: { target: totTarget, used: totUsed, unused: totUnused, maxScore: totMaxScore, sumScore: totSumScore, certs: totCerts, courses: totCourses, lessons: totLessons }
    },
    staff: dsStaff,
    student: dsStudent,
    public: dsPublic
  };

  syncActiveAiPass9LegacyRefs();
  renderActiveAiPass9Views();
}

function syncActiveAiPass9LegacyRefs() {
  const cur = aiPass9Datasets[activeAiPass9Group] || aiPass9Datasets.all;
  aiPass9UnitRows = cur.rows;
  aiPass9UnitTotals = cur.totals;
}

function switchAiPass9Group(groupKey) {
  if (!AIPASS9_GROUP_META[groupKey]) return;
  activeAiPass9Group = groupKey;
  syncActiveAiPass9LegacyRefs();
  renderActiveAiPass9Views();
}

function renderActiveAiPass9Views() {
  const meta = AIPASS9_GROUP_META[activeAiPass9Group] || AIPASS9_GROUP_META.all;
  const ds = aiPass9Datasets[activeAiPass9Group] || aiPass9Datasets.all;

  // อัปเดตสถานะปุ่มแท็บทั้ง 2 หน้าให้ตรงกันเสมอ
  ['all', 'staff', 'student', 'public'].forEach(k => {
    const b1 = document.getElementById(`ap9-tab-${k}`);
    const b2 = document.getElementById(`ap9i-tab-${k}`);
    if (b1) b1.classList.toggle('active', k === activeAiPass9Group);
    if (b2) b2.classList.toggle('active', k === activeAiPass9Group);
  });

  // อัปเดตหัวข้อและธีมตารางในหน้า Page 2
  const cardTitle = document.getElementById('ap9-card-title');
  if (cardTitle) cardTitle.textContent = meta.cardTitle;
  const colLabel1 = document.getElementById('ap9-col-group-label');
  if (colLabel1) colLabel1.textContent = meta.colGroupLabel;
  const thead1 = document.getElementById('ap9-thead-row1');
  if (thead1) thead1.className = `bg-gradient-to-r ${meta.theadGrad} text-white text-center`;
  const tfoot1 = document.getElementById('aiPass9UnitTableFoot');
  if (tfoot1) tfoot1.className = `bg-gradient-to-r ${meta.tfootGrad} text-white font-bold`;

  // อัปเดตหัวข้อและธีมตารางในหน้า Page 1C (Infographic)
  const colLabel2 = document.getElementById('ap9i-col-group-label');
  if (colLabel2) colLabel2.textContent = meta.colGroupLabel;
  const thead2 = document.getElementById('ap9i-thead-row1');
  if (thead2) thead2.className = `bg-gradient-to-r ${meta.theadGrad} text-white text-center`;
  const tfoot2 = document.getElementById('ap9i-tfoot');
  if (tfoot2) tfoot2.className = `bg-gradient-to-r ${meta.tfootGrad} text-white font-bold`;

  renderModernAiPass9TableTo('aiPass9UnitTableBody', 'ap9-tot', ds.rows, ds.totals);
  renderModernAiPass9TableTo('aiPass9InfoTableBody', 'ap9i-tot', ds.rows, ds.totals);
  renderAiPass9InfoVisuals();
}

async function fetchAndComputeAiPass9Data() {
  await ensureMasterUnitsLoaded();
  const [allStfRes, allStuRes, allPubRes, allRecRes, reconRes] = await Promise.all([
    fetchAllRows(() => db.from('v_users_staff_public').select('*').eq('role', 'staff').eq('is_active', true)),
    fetchAllRows(() => db.from('learners_students').select('*').eq('academic_term', activeTermCode)),
    fetchAllRows(() => db.from('learners_public').select('*')),
    fetchAllRows(() => db.from('learning_records').select('unit_id, learner_type, learner_ref_id, cert_drive_url, record_mode, usage_choice, usage_custom, future_interest').eq('term_id', activeTermId)),
    db.from('v_quota_reconciliation').select('*').eq('term_id', activeTermId)
  ]);
  buildAllAiPass9Datasets(
    allStfRes.data || [],
    allStuRes.data || [],
    allPubRes.data || [],
    allRecRes.data || [],
    reconRes.data || []
  );
}

async function loadDirectivePage() {
  try {
    await ensureMasterUnitsLoaded();
    const [stfSumRes, areaRes, topCourseRes, topScoreRes, reconRes, allStfRes, allStuRes, allPubRes, allRecRes] = await Promise.all([
      db.from('v_directive_staff_summary').select('*'),
      db.from('v_area_rankings').select('*').eq('term_id', activeTermId),
      db.from('v_top10_courses').select('*').limit(30),
      db.from('v_users_staff_public').select('full_name, position, unit_id, aipass_score, aipass_lessons').eq('role', 'staff').eq('is_active', true).order('aipass_score', { ascending: false }).limit(10),
      db.from('v_quota_reconciliation').select('*').eq('term_id', activeTermId),
      fetchAllRows(() => db.from('v_users_staff_public').select('*').eq('role', 'staff').eq('is_active', true)),
      fetchAllRows(() => db.from('learners_students').select('*').eq('academic_term', activeTermCode)),
      fetchAllRows(() => db.from('learners_public').select('*')),
      fetchAllRows(() => db.from('learning_records').select('unit_id, learner_type, learner_ref_id, cert_drive_url, record_mode').eq('term_id', activeTermId))
    ]);

    staffDirectiveRows = stfSumRes.data || [];
    areaRankingRows = areaRes.data || [];
    top10CourseRows = topCourseRes.data || [];
    top10ScoreRows = topScoreRes.data || [];

    // 1. คำนวณครบทั้ง 4 ชุดข้อมูล (รวม 3 กลุ่ม, บุคลากร, นักศึกษา, ประชาชน)
    buildAllAiPass9Datasets(
      allStfRes.data || [],
      allStuRes.data || [],
      allPubRes.data || [],
      allRecRes.data || [],
      reconRes.data || []
    );

    // 2. KPI Strip ด้านบน (บุคลากร / นักศึกษาขั้นพื้นฐาน / ประชาชน)
    const stfTotals = aiPass9Datasets.staff.totals;
    const stfTotalFromDb = staffDirectiveRows.reduce((s, r) => s + Number(r.total_staff || 0), 0);
    const stfTargetBase = stfTotals.target > 0 ? stfTotals.target : stfTotalFromDb;
    const stfReg = stfTotals.used;
    const stfPct = stfTargetBase > 0 ? ((stfReg / stfTargetBase) * 100).toFixed(1) : '0.0';

    const stuList = (allStuRes.data || []).filter(x => isAipassRegistered(x));
    const basicReg = stuList.filter(x => ['ประถม', 'ม.ต้น', 'ม.ปลาย'].includes(x.education_level)).length;
    const vocReg = stuList.filter(x => x.education_level === 'ปวช.').length;

    let basicTargetTotal = 0, prisonTotal = 0;
    (reconRes.data || []).forEach(r => {
      basicTargetTotal += Number(r.target_primary || 0) + Number(r.target_junior || 0) + Number(r.target_senior || 0);
      prisonTotal += Number(r.prison_total || 0);
    });
    const basicNetTarget = Math.max(0, basicTargetTotal - prisonTotal);
    const basicPct = basicNetTarget > 0 ? ((basicReg / basicNetTarget) * 100).toFixed(1) : '0.0';
    const pubTotal = aiPass9Datasets.public.totals.used;

    document.getElementById('dir-staff-reg').textContent = stfReg.toLocaleString();
    document.getElementById('dir-staff-total').textContent = stfTargetBase.toLocaleString();
    document.getElementById('dir-staff-pct').textContent = `${stfPct}%`;

    document.getElementById('dir-stu-reg').textContent = basicReg.toLocaleString();
    document.getElementById('dir-stu-net').textContent = basicNetTarget.toLocaleString();
    document.getElementById('dir-stu-pct').textContent = `${basicPct}%`;
    document.getElementById('dir-voc-count').textContent = vocReg.toLocaleString();
    document.getElementById('dir-prison-count').textContent = prisonTotal.toLocaleString();
    document.getElementById('dir-pub-reg').textContent = pubTotal.toLocaleString();

    renderDirectiveStaff();
    renderAreaLeaderboard();
    usageReportRecords = allRecRes.data || [];
    renderTop10Courses();
    renderTop10Scores();
    renderDirectiveUsageReport();
    lucide.createIcons();
  } catch (err) {
    console.error('Summary 9 units load error:', err);
  }
}

function renderModernAiPass9TableTo(tbodyId, totalPrefix, rows, totals) {
  const tbody = document.getElementById(tbodyId);
  if (tbody) {
    const topMax = totals.maxScore;
    tbody.innerHTML = rows.map(r => {
      const hasTarget = r.target > 0;
      const pct = hasTarget ? Math.min(100, Math.round((r.used / r.target) * 100)) : (r.used > 0 ? 100 : 0);
      const isComplete = hasTarget && r.unused === 0;
      const isMaxHolder = topMax > 0 && r.maxScore === topMax;

      const seqHtml = r.isProv
        ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#E4F5EE] text-[#1D5142] border border-[#BFE5D6]">จังหวัด</span>'
        : `<span class="inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-semibold bg-[#F3F8F6] text-[#2C5C4E] border border-[#DCEAE4]">${r.seqNo}</span>`;

      const unusedBadge = r.unused > 0
        ? `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FFF1EE] text-[#B55039] border border-[#FAD4CA]">${r.unused.toLocaleString()}</span>`
        : `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#F4F7F6] text-[#83968F]">0</span>`;

      const usedBadge = `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${isComplete ? 'bg-[#E6F8F0] text-[#186A4D] border border-[#BFEAD7]' : (r.used > 0 ? 'bg-[#F0F7FF] text-[#265A94] border border-[#CFE2FA]' : 'bg-[#F4F7F6] text-[#83968F]')}">${r.used.toLocaleString()}</span>`;

      const maxScoreHtml = isMaxHolder
        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#FFF8E6] text-[#9E6B1E] font-bold border border-[#F5DFAA]">👑 ${r.maxScore.toLocaleString()}</span>`
        : `<span class="text-[#4A5550]">${r.maxScore.toLocaleString()}</span>`;

      const progressSub = hasTarget
        ? `<div class="flex items-center gap-2 mt-1">
             <div class="w-24 h-1.5 rounded-full bg-[#EAF1EE] overflow-hidden">
               <div class="h-full rounded-full ${isComplete ? 'bg-[#22C55E]' : 'bg-[#3D7A68]'}" style="width:${pct}%"></div>
             </div>
             <span class="text-[10px] text-[#6E7B75] tabular-nums">${pct}%</span>
           </div>`
        : `<span class="inline-block mt-0.5 text-[10px] text-[#8C9893]">${r.used > 0 ? 'เข้าใช้งานแล้ว ' + r.used.toLocaleString() + ' คน' : 'ไม่กำหนดเป้าหมาย'}</span>`;

      return `
        <tr class="${r.isProv ? 'bg-[#F5FBF8]/80' : 'hover:bg-[#FAFDFB]'} transition">
          <td class="px-3 py-2.5 text-center border-r border-[#EEF4F1]">${seqHtml}</td>
          <td class="px-4 py-2.5 border-r border-[#EEF4F1]">
            <div class="font-semibold text-[#1F3A32] leading-snug">${r.unit_name}</div>
            ${progressSub}
          </td>
          <td class="px-3.5 py-2.5 text-right font-semibold text-[#4A5550] tabular-nums border-r border-[#E2ECE8]">${r.target.toLocaleString()}</td>
          <td class="px-3 py-2.5 text-right tabular-nums">${usedBadge}</td>
          <td class="px-3 py-2.5 text-right tabular-nums border-r border-[#E2ECE8]">${unusedBadge}</td>
          <td class="px-3 py-2.5 text-right tabular-nums">${maxScoreHtml}</td>
          <td class="px-3 py-2.5 text-right font-bold text-[#1D5142] tabular-nums border-r border-[#E2ECE8]">${r.sumScore.toLocaleString()}</td>
          <td class="px-3 py-2.5 text-right font-medium text-[#5B4196] tabular-nums">${r.certs.toLocaleString()}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-[#2C5C4E] tabular-nums">${r.courses.toLocaleString()}</td>
          <td class="px-3 py-2.5 text-right text-[#4A5550] tabular-nums">${r.lessons.toLocaleString()}</td>
        </tr>
      `;
    }).join('');
  }

  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setTxt(`${totalPrefix}-target`, totals.target.toLocaleString());
  setTxt(`${totalPrefix}-used`, totals.used.toLocaleString());
  setTxt(`${totalPrefix}-unused`, totals.unused.toLocaleString());
  setTxt(`${totalPrefix}-maxscore`, totals.maxScore.toLocaleString());
  setTxt(`${totalPrefix}-sumscore`, totals.sumScore.toLocaleString());
  setTxt(`${totalPrefix}-certs`, totals.certs.toLocaleString());
  setTxt(`${totalPrefix}-courses`, totals.courses.toLocaleString());
  setTxt(`${totalPrefix}-lessons`, totals.lessons.toLocaleString());
}

function renderAiPass9InfoVisuals() {
  const meta = AIPASS9_GROUP_META[activeAiPass9Group] || AIPASS9_GROUP_META.all;
  const ds = aiPass9Datasets[activeAiPass9Group] || aiPass9Datasets.all;
  const t = ds.totals;
  const rows = ds.rows;
  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

  // อัปเดต Hero Banner & สีธีมตามกลุ่ม
  const heroEl = document.getElementById('ap9i-hero-banner');
  if (heroEl) {
    heroEl.className = `relative overflow-hidden rounded-3xl bg-gradient-to-r ${meta.heroGrad} text-white p-6 sm:p-7 shadow-sm transition-all`;
  }
  setTxt('ap9i-hero-group-badge', meta.heroBadge);
  setTxt('ap9i-hero-title', meta.heroTitle);
  setTxt('ap9i-usage-label', meta.usageLabel);
  setTxt('ap9i-kpi-used-label', meta.kpiUsedLabel);
  setTxt('ap9i-chart-title', meta.chartTitle);
  setTxt('ap9i-table-title', meta.tableTitle);
  setTxt('ap9i-target-note', meta.targetNote);
  setTxt('ap9i-updated-at', new Date().toLocaleString('th-TH', { dateStyle: 'long', timeStyle: 'short' }));

  const hasTarget = t.target > 0;
  const usagePct = hasTarget ? ((t.used / t.target) * 100).toFixed(1) : (t.used > 0 ? '100.0' : '0.0');
  const barPct = Math.min(100, Number(usagePct));
  const avgScore = t.used > 0 ? Math.round(t.sumScore / t.used) : 0;
  const avgCert = t.used > 0 ? (t.certs / t.used).toFixed(1) : '0.0';

  setTxt('ap9i-usage-pct', hasTarget ? `${usagePct}%` : `${t.used.toLocaleString()} คน`);
  const barEl = document.getElementById('ap9i-usage-bar');
  if (barEl) barEl.style.width = `${barPct}%`;
  setTxt('ap9i-hero-used', t.used.toLocaleString());
  setTxt('ap9i-hero-target', t.target.toLocaleString());
  setTxt('ap9i-hero-unused', t.unused.toLocaleString());

  // 5 KPI Cards
  const topSumUnit = [...rows].sort((a, b) => b.sumScore - a.sumScore)[0];
  const topMaxUnit = [...rows].sort((a, b) => b.maxScore - a.maxScore)[0];
  const topCourseUnit = [...rows].sort((a, b) => b.courses - a.courses || b.certs - a.certs)[0];

  setTxt('ap9i-kpi-used', t.used.toLocaleString());
  setTxt('ap9i-kpi-target', t.target.toLocaleString());
  setTxt('ap9i-kpi-unused', t.unused.toLocaleString());
  setTxt('ap9i-kpi-sumscore', t.sumScore.toLocaleString());
  setTxt('ap9i-kpi-avgscore', avgScore.toLocaleString());
  setTxt('ap9i-kpi-maxscore', t.maxScore.toLocaleString());
  setTxt('ap9i-kpi-maxunit', topMaxUnit && topMaxUnit.maxScore > 0 ? topMaxUnit.unit_name : 'ยังไม่มีคะแนน');
  setTxt('ap9i-kpi-certs', t.certs.toLocaleString());
  setTxt('ap9i-kpi-avgcert', avgCert);
  setTxt('ap9i-kpi-courses', t.courses.toLocaleString());
  setTxt('ap9i-kpi-lessons', t.lessons.toLocaleString());

  // แถบเทียบ 3 กลุ่มย่อย (แสดงเฉพาะเมื่อเลือกโหมด "รวมทั้ง 3 กลุ่ม")
  const g3Strip = document.getElementById('ap9i-3group-strip');
  if (g3Strip) {
    g3Strip.classList.toggle('hidden', activeAiPass9Group !== 'all');
    if (activeAiPass9Group === 'all') {
      const s1 = aiPass9Datasets.staff.totals;
      const s2 = aiPass9Datasets.student.totals;
      const s3 = aiPass9Datasets.public.totals;
      setTxt('ap9i-g3-stf-used', `${s1.used.toLocaleString()} คน`);
      setTxt('ap9i-g3-stf-score', s1.sumScore.toLocaleString());
      setTxt('ap9i-g3-stf-cert', s1.certs.toLocaleString());
      setTxt('ap9i-g3-stf-course', s1.courses.toLocaleString());
      setTxt('ap9i-g3-stf-lesson', s1.lessons.toLocaleString());

      setTxt('ap9i-g3-stu-used', `${s2.used.toLocaleString()} คน`);
      setTxt('ap9i-g3-stu-score', s2.sumScore.toLocaleString());
      setTxt('ap9i-g3-stu-cert', s2.certs.toLocaleString());
      setTxt('ap9i-g3-stu-course', s2.courses.toLocaleString());
      setTxt('ap9i-g3-stu-lesson', s2.lessons.toLocaleString());

      setTxt('ap9i-g3-pub-used', `${s3.used.toLocaleString()} คน`);
      setTxt('ap9i-g3-pub-score', s3.sumScore.toLocaleString());
      setTxt('ap9i-g3-pub-cert', s3.certs.toLocaleString());
      setTxt('ap9i-g3-pub-course', s3.courses.toLocaleString());
      setTxt('ap9i-g3-pub-lesson', s3.lessons.toLocaleString());
    }
  }

  // Spotlight 3 Cards
  setTxt('ap9i-spot-sum-name', topSumUnit && topSumUnit.sumScore > 0 ? topSumUnit.unit_name : 'รอข้อมูลคะแนน');
  setTxt('ap9i-spot-sum-val', topSumUnit ? topSumUnit.sumScore.toLocaleString() : '0');
  setTxt('ap9i-spot-max-name', topMaxUnit && topMaxUnit.maxScore > 0 ? topMaxUnit.unit_name : 'รอข้อมูลคะแนน');
  setTxt('ap9i-spot-max-val', topMaxUnit ? topMaxUnit.maxScore.toLocaleString() : '0');
  setTxt('ap9i-spot-course-name', topCourseUnit && topCourseUnit.courses > 0 ? topCourseUnit.unit_name : 'รอข้อมูลคอร์สจบ');
  setTxt('ap9i-spot-course-val', `${topCourseUnit ? topCourseUnit.courses.toLocaleString() : 0} คอร์ส`);
  setTxt('ap9i-spot-course-sub', `${topCourseUnit ? topCourseUnit.certs.toLocaleString() : 0} ใบรับรอง`);

  // กราฟแท่งแนวนอนเปรียบเทียบคะแนนรวม 9 หน่วยงาน
  const ctx = document.getElementById('aiPass9InfoChart');
  if (ctx && typeof Chart !== 'undefined') {
    if (aiPass9InfoChartInstance) aiPass9InfoChartInstance.destroy();
    const shortLabels = rows.map(r => r.isProv ? 'สนง.สกร.จ.ลำพูน' : r.unit_name.replace('สกร.ระดับอำเภอ', 'อ.'));
    const pal = meta.chartColors;
    const barColors = rows.map((r, i) => r.isProv ? pal[0] : (i % 2 === 1 ? pal[1] : pal[2]));
    aiPass9InfoChartInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: shortLabels,
        datasets: [{
          label: `คะแนนรวม Ai Pass (${meta.shortName})`,
          data: rows.map(r => r.sumScore),
          backgroundColor: barColors,
          borderRadius: 8,
          maxBarThickness: 22
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (item) => ` คะแนนรวม (${meta.shortName}): ${Number(item.raw || 0).toLocaleString()} คะแนน`
            }
          }
        },
        scales: {
          x: {
            beginAtZero: true,
            grid: { color: '#EEF4F1' },
            ticks: { font: { family: 'Prompt', size: 11 } }
          },
          y: {
            grid: { display: false },
            ticks: { font: { family: 'Prompt', size: 11, weight: '500' }, color: '#2F3633' }
          }
        }
      }
    });
  }
  lucide.createIcons();
}

async function loadAiPass9InfoPage() {
  try {
    await fetchAndComputeAiPass9Data();
  } catch (err) {
    console.error('AiPass 9-unit infographic load error:', err);
  }
}

async function saveAiPass9InfoAsImage() {
  const area = document.getElementById('aiPass9InfoCaptureArea');
  if (!area || typeof html2canvas === 'undefined') {
    Swal.fire('ไม่สามารถบันทึกภาพได้', 'กรุณารีเฟรชหน้าเว็บแล้วลองใหม่อีกครั้ง', 'warning');
    return;
  }
  const meta = AIPASS9_GROUP_META[activeAiPass9Group] || AIPASS9_GROUP_META.all;
  Swal.fire({ title: `กำลังสร้างไฟล์อินโฟกราฟิก (${meta.shortName})...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const canvas = await html2canvas(area, { scale: 2, backgroundColor: '#FAF8F5', useCORS: true });
    const link = document.createElement('a');
    link.download = `อินโฟกราฟิก_AiPass_9หน่วยงาน_${meta.fileSlug}_ลำพูน_${activeTermCode.replace('/', '-')}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    Swal.close();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'บันทึกรูปภาพไม่สำเร็จ', text: err.message });
  }
}

async function openEditStaffTargetsModal() {
  if (!currentUser || currentUser.role !== 'super_admin') return;
  await ensureMasterUnitsLoaded();
  const orderedUnits = getOrdered9Units();
  const staffMap = getStaffTargetsMap();
  const pubMap = getPublicTargetsMap();

  const inputsHtml = orderedUnits.map(u => {
    const code = String(u.unit_code || '');
    const isProv = u.unit_type === 'province' || code.toUpperCase() === 'P51' || String(u.unit_name || '').includes('ประจำจังหวัด');
    const label = isProv ? 'สำนักงาน สกร.ประจำจังหวัดลำพูน' : u.unit_name;
    return `
      <div class="grid grid-cols-12 items-center gap-2">
        <label class="col-span-6 text-xs text-[#2F3633] truncate">${label}</label>
        <input id="stf-tgt-${code}" type="number" min="0" value="${Number(staffMap[code] ?? 0)}" class="col-span-3 px-2 py-1.5 border rounded-xl text-right text-xs font-semibold">
        <input id="pub-tgt-${code}" type="number" min="0" value="${Number(pubMap[code] ?? 0)}" class="col-span-3 px-2 py-1.5 border rounded-xl text-right text-xs font-semibold">
      </div>
    `;
  }).join('');

  const { value: updated } = await Swal.fire({
    title: 'ตั้งค่าเป้าหมายบุคลากร & ประชาชน (9 หน่วยงาน)',
    width: 580,
    html: `
      <div class="text-left space-y-2.5">
        <p class="text-[11px] text-[#6E7B75] bg-[#FAF8F5] p-2.5 rounded-xl border border-[#EAE4DC]">หมายเหตุ: เป้าหมาย<strong>นักศึกษา</strong>ดึงอัตโนมัติจากหน้า "จัดสรรยอดนักศึกษา / ภาคเรียน" (หักเรือนจำ)</p>
        <div class="grid grid-cols-12 text-[11px] font-bold text-[#2C5C4E] px-1">
          <span class="col-span-6">หน่วยงาน / สถานศึกษา</span>
          <span class="col-span-3 text-right">เป้าบุคลากร</span>
          <span class="col-span-3 text-right">เป้าประชาชน</span>
        </div>
        <div class="space-y-2 max-h-72 overflow-y-auto pr-1">${inputsHtml}</div>
      </div>
    `,
    confirmButtonText: 'บันทึกเป้าหมาย',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const nextStaff = {};
      const nextPub = {};
      orderedUnits.forEach(u => {
        const code = String(u.unit_code || '');
        nextStaff[code] = Math.max(0, parseInt(document.getElementById(`stf-tgt-${code}`)?.value) || 0);
        nextPub[code] = Math.max(0, parseInt(document.getElementById(`pub-tgt-${code}`)?.value) || 0);
      });
      return { nextStaff, nextPub };
    }
  });

  if (!updated) return;
  localStorage.setItem('aipass_lpn_staff_targets', JSON.stringify(updated.nextStaff));
  localStorage.setItem('aipass_lpn_public_targets', JSON.stringify(updated.nextPub));
  // บันทึกลง Supabase master_units ด้วยเพื่อให้ทุกเครื่องเห็นยอดเป้าหมายตรงกัน
  try {
    await Promise.all(orderedUnits.filter(u => u.unit_id > 0).map(u => {
      const code = String(u.unit_code || '');
      return db.from('master_units').update({
        target_staff: updated.nextStaff[code] ?? 0,
        target_public: updated.nextPub[code] ?? 0
      }).eq('unit_id', u.unit_id);
    }));
    const { data: refreshedUnits } = await db.from('master_units').select('*').order('unit_code');
    if (refreshedUnits && refreshedUnits.length) allUnits = refreshedUnits;
  } catch (e) { console.warn('Sync master_units targets skipped:', e.message); }
  await loadDirectivePage();
  if (!document.getElementById('page-aipass9-info').classList.contains('hidden')) {
    await loadAiPass9InfoPage();
  }
  Swal.fire({ icon: 'success', title: 'อัปเดตเป้าหมายเรียบร้อย', timer: 1300, showConfirmButton: false });
}

async function saveAiPass9UnitTableAsImage() {
  const area = document.getElementById('aiPass9UnitTableCapture');
  if (!area || typeof html2canvas === 'undefined') {
    Swal.fire('ไม่สามารถบันทึกภาพได้', 'กรุณารีเฟรชหน้าเว็บแล้วลองใหม่อีกครั้ง', 'warning');
    return;
  }
  const meta = AIPASS9_GROUP_META[activeAiPass9Group] || AIPASS9_GROUP_META.all;
  Swal.fire({ title: `กำลังสร้างรูปภาพตาราง (${meta.shortName})...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const canvas = await html2canvas(area, { scale: 2, backgroundColor: '#FFFFFF', useCORS: true });
    const link = document.createElement('a');
    link.download = `ตารางสรุปAiPass_9หน่วยงาน_${meta.fileSlug}_ลำพูน_${activeTermCode.replace('/', '-')}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    Swal.close();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'บันทึกรูปภาพไม่สำเร็จ', text: err.message });
  }
}

function buildAiPass9UnitWorksheet(groupKey = activeAiPass9Group) {
  const meta = AIPASS9_GROUP_META[groupKey] || AIPASS9_GROUP_META.all;
  const ds = aiPass9Datasets[groupKey] || aiPass9Datasets.all;
  const rows = ds.rows;
  const tot = ds.totals;

  const aoa = [
    ['ที่', 'หน่วยงาน/สถานศึกษา', 'เป้าหมาย', 'Ai Pass', '', '', '', '', '', ''],
    ['', '', '', meta.colGroupLabel, '', 'คะแนน', '', 'จำนวน', '', ''],
    ['', '', '', 'เข้าใช้', 'ยังไม่เข้าใช้', 'มากที่สุด', 'รวม', 'ใบรับรอง', 'คอร์ส', 'บทเรียน'],
    ...rows.map(r => [
      r.seqNo, r.unit_name, r.target, r.used, r.unused, r.maxScore, r.sumScore, r.certs, r.courses, r.lessons
    ]),
    [
      'รวมทั้งสิ้น', '',
      tot.target, tot.used, tot.unused,
      tot.maxScore, tot.sumScore,
      tot.certs, tot.courses, tot.lessons
    ]
  ];

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const lastRowIdx = aoa.length - 1;
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 2, c: 0 } },
    { s: { r: 0, c: 1 }, e: { r: 2, c: 1 } },
    { s: { r: 0, c: 2 }, e: { r: 2, c: 2 } },
    { s: { r: 0, c: 3 }, e: { r: 0, c: 9 } },
    { s: { r: 1, c: 3 }, e: { r: 1, c: 4 } },
    { s: { r: 1, c: 5 }, e: { r: 1, c: 6 } },
    { s: { r: 1, c: 7 }, e: { r: 1, c: 9 } },
    { s: { r: lastRowIdx, c: 0 }, e: { r: lastRowIdx, c: 1 } }
  ];
  ws['!cols'] = [
    { wch: 6 }, { wch: 32 }, { wch: 11 }, { wch: 10 }, { wch: 13 },
    { wch: 12 }, { wch: 14 }, { wch: 11 }, { wch: 10 }, { wch: 12 }
  ];
  return ws;
}

function exportAiPass9All4SheetsExcel() {
  if (!aiPass9Datasets.all.rows.length) {
    Swal.fire('ไม่พบข้อมูล', 'กรุณารอโหลดข้อมูลตารางสักครู่', 'info');
    return;
  }
  const wb = XLSX.utils.book_new();
  ['all', 'staff', 'student', 'public'].forEach(k => {
    XLSX.utils.book_append_sheet(wb, buildAiPass9UnitWorksheet(k), AIPASS9_GROUP_META[k].sheetName);
  });
  XLSX.writeFile(wb, `รายงานAiPass_9หน่วยงาน_ครบ4ชีต_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

function exportAiPass9CurrentSheetExcel() {
  const meta = AIPASS9_GROUP_META[activeAiPass9Group] || AIPASS9_GROUP_META.all;
  const ds = aiPass9Datasets[activeAiPass9Group] || aiPass9Datasets.all;
  if (!ds.rows.length) {
    Swal.fire('ไม่พบข้อมูล', 'กรุณารอโหลดข้อมูลตารางสักครู่', 'info');
    return;
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, buildAiPass9UnitWorksheet(activeAiPass9Group), meta.sheetName);
  XLSX.writeFile(wb, `ตารางสรุปAiPass_9หน่วยงาน_${meta.fileSlug}_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

function exportAiPass9UnitTableExcel() {
  exportAiPass9All4SheetsExcel();
}

function switchStaffViewMode(mode) {
  staffViewMode = mode;
  document.getElementById('btn-staff-6cat').classList.toggle('active', mode === '6cat');
  document.getElementById('btn-staff-3grp').classList.toggle('active', mode === '3grp');
  renderDirectiveStaff();
}

function renderDirectiveStaff() {
  let displayRows = [];
  if (staffViewMode === '6cat') {
    const order6 = ['ผู้บริหาร', 'ข้าราชการครู', 'บุคลากรทางการศึกษาอื่น', 'พนักงานราชการ', 'ลูกจ้างประจำ', 'ลูกจ้างชั่วคราว/จ้างเหมาบริการ'];
    displayRows = order6.map(cat => {
      const f = staffDirectiveRows.find(r => r.staff_category === cat);
      return {
        label: cat,
        total: f ? Number(f.total_staff) : 0,
        reg: f ? Number(f.registered_staff) : 0,
        score: f ? Number(f.total_score) : 0
      };
    });
  } else {
    const order3 = ['ข้าราชการ (ขรก.)', 'พนักงานราชการ (พรก.)', 'ลูกจ้าง / จ้างเหมาบริการ'];
    displayRows = order3.map(grp => {
      const matches = staffDirectiveRows.filter(r => r.staff_group_3 === grp);
      return {
        label: grp,
        total: matches.reduce((s, r) => s + Number(r.total_staff || 0), 0),
        reg: matches.reduce((s, r) => s + Number(r.registered_staff || 0), 0),
        score: matches.reduce((s, r) => s + Number(r.total_score || 0), 0)
      };
    });
  }

  const tbody = document.getElementById('directiveStaffTableBody');
  tbody.innerHTML = displayRows.map(r => {
    const pct = r.total > 0 ? ((r.reg / r.total) * 100).toFixed(1) : '0.0';
    return `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 font-medium text-[#2F3633]">${r.label}</td>
        <td class="px-3 py-2.5 text-center">${r.total.toLocaleString()}</td>
        <td class="px-3 py-2.5 text-center font-semibold text-[#2C5C4E]">${r.reg.toLocaleString()}</td>
        <td class="px-3 py-2.5 text-center"><span class="px-2 py-0.5 rounded-full bg-[#EBF4F0] text-[#2C5C4E] font-medium">${pct}%</span></td>
        <td class="px-3 py-2.5 text-right text-[#6E7B75]">${r.score.toLocaleString()}</td>
      </tr>
    `;
  }).join('');

  // วาดกราฟแท่งแนวนอนด้วย Chart.js
  const ctx = document.getElementById('directiveStaffChart');
  if (staffChartInstance) staffChartInstance.destroy();
  staffChartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: displayRows.map(r => r.label),
      datasets: [
        { label: 'ลงทะเบียนแล้ว (คน)', data: displayRows.map(r => r.reg), backgroundColor: '#3D7A68', borderRadius: 6 },
        { label: 'บุคลากรทั้งหมด (คน)', data: displayRows.map(r => r.total), backgroundColor: '#D4E6DF', borderRadius: 6 }
      ]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { family: 'Prompt', size: 11 } } } },
      scales: { x: { beginAtZero: true }, y: { ticks: { font: { family: 'Prompt', size: 11 } } } }
    }
  });
}

function renderAreaLeaderboard() {
  const sortBy = document.getElementById('leaderboardSortSelect').value;
  const sorted = [...areaRankingRows].sort((a, b) => Number(b[sortBy] || 0) - Number(a[sortBy] || 0));
  const medals = ['🥇', '🥈', '🥉'];

  const tbody = document.getElementById('areaLeaderboardBody');
  tbody.innerHTML = sorted.map((r, i) => `
    <tr class="hover:bg-[#FAF8F5]">
      <td class="px-3 py-2.5 text-center font-bold">${medals[i] || (i + 1)}</td>
      <td class="px-3 py-2.5 font-medium text-[#2F3633]">${r.unit_name}</td>
      <td class="px-3 py-2.5 text-center font-semibold text-[#2C5C4E]">${Number(r.staff_registered).toLocaleString()} <span class="text-[11px] font-normal text-[#8C9893]">/ ${r.staff_total}</span></td>
      <td class="px-3 py-2.5 text-center font-semibold text-[#B55941]">${Number(r.student_registered).toLocaleString()} <span class="text-[11px] font-normal text-[#8C9893]">/ ${Number(r.student_net_target).toLocaleString()}</span></td>
      <td class="px-3 py-2.5 text-center"><span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#FDF0EC] text-[#B55941]">${r.student_pct}%</span></td>
      <td class="px-3 py-2.5 text-center text-[#644891]">${Number(r.public_registered).toLocaleString()}</td>
      <td class="px-3 py-2.5 text-center font-bold text-[#2F3633]">${Number(r.courses_completed).toLocaleString()}</td>
    </tr>
  `).join('');
}

function renderTop10Courses() {
  const field = document.getElementById('top10CourseGroup').value;
  const sorted = [...top10CourseRows]
    .sort((a, b) => Number(b[field] || 0) - Number(a[field] || 0))
    .slice(0, 10);
  const maxVal = Math.max(1, ...sorted.map(x => Number(x[field] || 0)));

  const box = document.getElementById('top10CoursesList');
  if (!sorted.length) {
    box.innerHTML = '<p class="text-center py-6 text-[#6E7B75]">ยังไม่มีข้อมูลการเรียนจบหลักสูตร</p>';
    return;
  }
  box.innerHTML = sorted.map((c, idx) => {
    const val = Number(c[field] || 0);
    const pct = Math.round((val / maxVal) * 100);
    return `
      <div class="space-y-1">
        <div class="flex items-center justify-between gap-2">
          <span class="font-medium text-[#2F3633] truncate">${idx + 1}. ${c.course_name}</span>
          <span class="font-bold text-[#2C5C4E] shrink-0">${val.toLocaleString()} คน</span>
        </div>
        <div class="w-full h-2 bg-[#FAF8F5] rounded-full overflow-hidden border border-[#EAE4DC]">
          <div class="h-full bg-gradient-to-r from-[#3D7A68] to-[#74B39E] rounded-full" style="width:${pct}%"></div>
        </div>
      </div>
    `;
  }).join('');
}

function renderTop10Scores() {
  const box = document.getElementById('top10ScoresList');
  const medals = ['🥇', '🥈', '🥉'];
  if (!top10ScoreRows.length) {
    box.innerHTML = '<p class="text-center py-6 text-[#6E7B75]">ยังไม่มีข้อมูลคะแนนสะสมบุคลากร</p>';
    return;
  }
  const showNames = canViewPersonalNames();
  const pdpaNotice = showNames
    ? ''
    : `<div class="p-2.5 mb-2 rounded-xl bg-[#FEF7E6] border border-[#F3E2BA] flex items-center justify-between gap-2 text-[11px] text-[#855A18]">
         <span>🔒 แสดงเฉพาะชื่อ (ไม่แสดงนามสกุล) ตามหลัก PDPA — เข้าสู่ระบบเพื่อดูชื่อ-สกุลเต็ม</span>
         <button type="button" onclick="openLoginModal()" class="px-2.5 py-1 rounded-lg bg-[#3D7A68] text-white font-medium shrink-0 hover:bg-[#2C5C4E]">เข้าสู่ระบบ</button>
       </div>`;
  box.innerHTML = pdpaNotice + top10ScoreRows.map((s, idx) => {
    const u = allUnits.find(x => x.unit_id === s.unit_id);
    const displayName = showNames ? s.full_name : formatFirstNameOnly(s.full_name);
    const displaySub = `${s.position || '-'} • ${u ? u.unit_name : ''}`;
    return `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-6 text-center font-bold">${medals[idx] || (idx + 1)}</span>
          <div class="min-w-0">
            <p class="font-semibold text-[#2F3633] truncate">${displayName}</p>
            <p class="text-[11px] text-[#6E7B75] truncate">${displaySub}</p>
          </div>
        </div>
        <div class="text-right shrink-0 pl-2">
          <p class="font-bold text-[#9E6B1E]">${Number(s.aipass_score || 0).toLocaleString()} คะแนน</p>
          <p class="text-[10px] text-[#6E7B75]">${Number(s.aipass_lessons || 0).toLocaleString()} บทเรียน</p>
        </div>
      </div>
    `;
  }).join('');
}

// ======================== USAGE IMPACT & FUTURE INTEREST REPORT (ALL 3 GROUPS) ========================
function normalizeUsageGroupKey(learnerType) {
  if (learnerType === 'staff') return 'staff';
  if (learnerType === 'public') return 'public';
  return 'student';
}

function computeUsageImpactSummary(records) {
  const byUsage = {};
  const peopleSets = { all: new Set(), staff: new Set(), student: new Set(), public: new Set() };
  const customMap = {};
  const futureMap = {};

  (records || []).forEach(r => {
    const g = normalizeUsageGroupKey(r.learner_type);
    const personKey = `${g}_${r.learner_ref_id}`;

    const rawChoice = String(r.usage_choice || '').trim();
    const rawCustom = String(r.usage_custom || '').trim();
    const validChoice = rawChoice && rawChoice !== '-' ? rawChoice : '';
    const validCustom = rawCustom && rawCustom !== '-' ? rawCustom : '';

    if (validChoice || validCustom) {
      const label = validChoice || 'อื่นๆ (ระบุเพิ่มเติม)';
      if (!byUsage[label]) {
        byUsage[label] = {
          label,
          staffSet: new Set(),
          studentSet: new Set(),
          publicSet: new Set(),
          allSet: new Set(),
          rawCount: 0
        };
      }
      byUsage[label][`${g}Set`].add(personKey);
      byUsage[label].allSet.add(personKey);
      byUsage[label].rawCount++;

      peopleSets[g].add(personKey);
      peopleSets.all.add(personKey);

      if (validCustom) {
        const ck = `${g}::${validCustom}`;
        if (!customMap[ck]) customMap[ck] = { group: g, text: validCustom, people: new Set() };
        customMap[ck].people.add(personKey);
      }
    }

    const rawFuture = String(r.future_interest || '').trim();
    if (rawFuture && rawFuture !== '-') {
      const fk = `${g}::${rawFuture}`;
      if (!futureMap[fk]) futureMap[fk] = { group: g, text: rawFuture, people: new Set() };
      futureMap[fk].people.add(personKey);
    }
  });

  const rows = Object.values(byUsage).map(u => ({
    label: u.label,
    staff: u.staffSet.size,
    student: u.studentSet.size,
    public: u.publicSet.size,
    total: u.allSet.size,
    rawCount: u.rawCount
  })).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, 'th'));

  const customs = Object.values(customMap)
    .map(x => ({ group: x.group, text: x.text, count: x.people.size }))
    .sort((a, b) => b.count - a.count);

  const futures = Object.values(futureMap)
    .map(x => ({ group: x.group, text: x.text, count: x.people.size }))
    .sort((a, b) => b.count - a.count);

  return {
    rows,
    customs,
    futures,
    respondents: {
      all: peopleSets.all.size,
      staff: peopleSets.staff.size,
      student: peopleSets.student.size,
      public: peopleSets.public.size
    }
  };
}

function ensureDirectiveUsageSection() {
  if (document.getElementById('directive-usage-report-card')) return;
  const pageEl = document.getElementById('page-directive');
  if (!pageEl) return;

  const section = document.createElement('div');
  section.id = 'directive-usage-report-card';
  section.className = 'bg-white rounded-3xl border border-[#EAE4DC] p-5 sm:p-6 shadow-xs space-y-5 mt-6';
  section.innerHTML = `
    <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
      <div>
        <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#EEFAF5] border border-[#C6ECDC] text-[#277358] text-[11px] font-semibold mb-1.5">
          📊 รายงานผลสัมฤทธิ์การเรียนรู้ (ครบทั้ง 3 ประเภท)
        </div>
        <h3 class="text-base sm:text-lg font-bold text-[#2C5C4E]">สรุปการนำไปใช้ประโยชน์ &amp; ความสนใจเรียนรู้เพิ่มเติม</h3>
        <p class="text-xs text-[#6E7B75] mt-0.5">รวบรวมจากแบบฟอร์มรายงานผลของ บุคลากร นักศึกษา และประชาชนทั่วไป (นับจำนวนผู้รายงานไม่ซ้ำคนต่อหัวข้อ)</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div class="inline-flex p-1 rounded-2xl bg-[#FAF8F5] border border-[#EAE4DC] text-xs">
          <button type="button" id="usage-tab-all" onclick="switchUsageReportGroup('all')" class="px-3 py-1.5 rounded-xl font-medium transition">รวม 3 ประเภท</button>
          <button type="button" id="usage-tab-staff" onclick="switchUsageReportGroup('staff')" class="px-3 py-1.5 rounded-xl font-medium transition">บุคลากร</button>
          <button type="button" id="usage-tab-student" onclick="switchUsageReportGroup('student')" class="px-3 py-1.5 rounded-xl font-medium transition">นักศึกษา</button>
          <button type="button" id="usage-tab-public" onclick="switchUsageReportGroup('public')" class="px-3 py-1.5 rounded-xl font-medium transition">ประชาชน</button>
        </div>
        <button type="button" onclick="exportUsageImpactExcel()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#3D7A68] text-white text-xs font-medium hover:bg-[#2C5C4E] transition shadow-xs">
          ส่งออก Excel การนำไปใช้ประโยชน์
        </button>
      </div>
    </div>

    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
      <div class="p-3.5 rounded-2xl bg-[#FAF8F5] border border-[#EAE4DC]">
        <p class="text-[#6E7B75]">ผู้รายงานการนำไปใช้ประโยชน์รวม</p>
        <p id="usage-kpi-all" class="text-xl font-bold text-[#2C5C4E] mt-0.5">0 คน</p>
      </div>
      <div class="p-3.5 rounded-2xl bg-[#EEFAF5]/70 border border-[#C6ECDC]">
        <p class="text-[#277358]">บุคลากร</p>
        <p id="usage-kpi-staff" class="text-xl font-bold text-[#1B4E3C] mt-0.5">0 คน</p>
      </div>
      <div class="p-3.5 rounded-2xl bg-[#FFF2EE]/70 border border-[#FBD8CE]">
        <p class="text-[#B55039]">นักศึกษา</p>
        <p id="usage-kpi-student" class="text-xl font-bold text-[#9A3412] mt-0.5">0 คน</p>
      </div>
      <div class="p-3.5 rounded-2xl bg-[#F5F1FF]/70 border border-[#DFD4FC]">
        <p class="text-[#6649AD]">ประชาชนทั่วไป</p>
        <p id="usage-kpi-public" class="text-xl font-bold text-[#442D75] mt-0.5">0 คน</p>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div class="lg:col-span-5 space-y-2.5">
        <p id="usage-bars-title" class="text-xs font-bold text-[#2C5C4E]">อันดับรูปแบบการนำไปใช้ประโยชน์ (รวมทั้ง 3 ประเภท)</p>
        <div id="usageImpactBars" class="space-y-2.5 text-xs"></div>
      </div>
      <div class="lg:col-span-7 overflow-x-auto rounded-2xl border border-[#EAE4DC]">
        <table class="w-full text-xs">
          <thead class="bg-[#FAF8F5] text-[#2C5C4E] border-b border-[#EAE4DC]">
            <tr>
              <th class="px-3 py-2.5 text-left font-semibold">รูปแบบการนำไปใช้ประโยชน์</th>
              <th class="px-2.5 py-2.5 text-center font-semibold">บุคลากร</th>
              <th class="px-2.5 py-2.5 text-center font-semibold">นักศึกษา</th>
              <th class="px-2.5 py-2.5 text-center font-semibold">ประชาชน</th>
              <th class="px-2.5 py-2.5 text-center font-semibold">รวม (คน)</th>
              <th class="px-2.5 py-2.5 text-right font-semibold">ร้อยละ</th>
            </tr>
          </thead>
          <tbody id="usageImpactTableBody" class="divide-y divide-[#F0ECE4]"></tbody>
        </table>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-[#F0ECE4]">
      <div class="p-4 rounded-2xl bg-[#FAF8F5] border border-[#EAE4DC] space-y-2">
        <p class="text-xs font-bold text-[#2C5C4E]">📝 การนำไปใช้ประโยชน์เพิ่มเติมที่ระบุเอง (อื่นๆ)</p>
        <div id="usageCustomList" class="space-y-1.5 text-xs max-h-44 overflow-y-auto pr-1"></div>
      </div>
      <div class="p-4 rounded-2xl bg-[#F5F1FF]/50 border border-[#E5DCFC] space-y-2">
        <p class="text-xs font-bold text-[#5B3E99]">✨ หลักสูตร / หัวข้อที่ผู้เรียนสนใจเรียนรู้เพิ่มเติม</p>
        <div id="usageFutureList" class="space-y-1.5 text-xs max-h-44 overflow-y-auto pr-1"></div>
      </div>
    </div>
  `;
  pageEl.appendChild(section);
}

function switchUsageReportGroup(groupKey) {
  usageReportGroupFilter = groupKey;
  renderDirectiveUsageReport();
}

function renderDirectiveUsageReport() {
  ensureDirectiveUsageSection();
  const sum = computeUsageImpactSummary(usageReportRecords);
  const g = usageReportGroupFilter || 'all';
  const groupNames = { all: 'รวมทั้ง 3 ประเภท', staff: 'บุคลากร', student: 'นักศึกษา', public: 'ประชาชนทั่วไป' };
  const pillMeta = {
    staff: { label: 'บุคลากร', cls: 'bg-[#EEFAF5] text-[#277358]' },
    student: { label: 'นักศึกษา', cls: 'bg-[#FFF2EE] text-[#B55039]' },
    public: { label: 'ประชาชน', cls: 'bg-[#F5F1FF] text-[#6649AD]' }
  };

  ['all', 'staff', 'student', 'public'].forEach(k => {
    const btn = document.getElementById(`usage-tab-${k}`);
    if (!btn) return;
    const active = k === g;
    btn.classList.toggle('bg-[#2C5C4E]', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('text-[#4A5550]', !active);
  });

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt('usage-kpi-all', `${sum.respondents.all.toLocaleString()} คน`);
  setTxt('usage-kpi-staff', `${sum.respondents.staff.toLocaleString()} คน`);
  setTxt('usage-kpi-student', `${sum.respondents.student.toLocaleString()} คน`);
  setTxt('usage-kpi-public', `${sum.respondents.public.toLocaleString()} คน`);
  setTxt('usage-bars-title', `อันดับรูปแบบการนำไปใช้ประโยชน์ (${groupNames[g]})`);

  const field = g === 'all' ? 'total' : g;
  const sorted = [...sum.rows].sort((a, b) => b[field] - a[field]);
  const totalMetric = sorted.reduce((acc, r) => acc + r[field], 0);
  const maxVal = Math.max(1, ...sorted.map(r => r[field]));

  const barColors = {
    all: 'from-[#3D7A68] to-[#74B39E]',
    staff: 'from-[#1B5744] to-[#49A081]',
    student: 'from-[#A84A35] to-[#E07A5F]',
    public: 'from-[#5B3E99] to-[#967CD1]'
  };

  const barsEl = document.getElementById('usageImpactBars');
  if (barsEl) {
    const nonZero = sorted.filter(r => r[field] > 0);
    if (!nonZero.length) {
      barsEl.innerHTML = '<p class="text-center py-6 text-[#6E7B75]">ยังไม่มีข้อมูลการนำไปใช้ประโยชน์ในกลุ่มนี้</p>';
    } else {
      barsEl.innerHTML = nonZero.slice(0, 10).map((r, i) => {
        const val = r[field];
        const pctWidth = Math.round((val / maxVal) * 100);
        const pctShare = totalMetric > 0 ? ((val / totalMetric) * 100).toFixed(1) : '0.0';
        return `
          <div class="space-y-1">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-[#2F3633] leading-snug">${i + 1}. ${r.label}</span>
              <span class="font-bold text-[#2C5C4E] shrink-0">${val.toLocaleString()} คน <span class="font-normal text-[#6E7B75]">(${pctShare}%)</span></span>
            </div>
            <div class="w-full h-2 bg-[#FAF8F5] rounded-full overflow-hidden border border-[#EAE4DC]">
              <div class="h-full bg-gradient-to-r ${barColors[g]} rounded-full" style="width:${pctWidth}%"></div>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  const tbody = document.getElementById('usageImpactTableBody');
  if (tbody) {
    if (!sorted.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center py-6 text-[#6E7B75]">ยังไม่มีข้อมูลการนำไปใช้ประโยชน์ในภาคเรียนนี้</td></tr>';
    } else {
      const grandTotal = sorted.reduce((acc, r) => acc + r.total, 0);
      tbody.innerHTML = sorted.map(r => {
        const pct = grandTotal > 0 ? ((r.total / grandTotal) * 100).toFixed(1) : '0.0';
        return `
          <tr class="hover:bg-[#FAF8F5]">
            <td class="px-3 py-2 font-medium text-[#2F3633]">${r.label}</td>
            <td class="px-2.5 py-2 text-center font-semibold text-[#277358]">${r.staff.toLocaleString()}</td>
            <td class="px-2.5 py-2 text-center font-semibold text-[#B55039]">${r.student.toLocaleString()}</td>
            <td class="px-2.5 py-2 text-center font-semibold text-[#6649AD]">${r.public.toLocaleString()}</td>
            <td class="px-2.5 py-2 text-center font-bold text-[#2C5C4E]">${r.total.toLocaleString()}</td>
            <td class="px-2.5 py-2 text-right text-[#6E7B75]">${pct}%</td>
          </tr>
        `;
      }).join('');
    }
  }

  const renderNoteItems = (elId, items, emptyText) => {
    const el = document.getElementById(elId);
    if (!el) return;
    const filtered = g === 'all' ? items : items.filter(x => x.group === g);
    if (!filtered.length) {
      el.innerHTML = `<p class="text-[#6E7B75] py-2">${emptyText}</p>`;
      return;
    }
    el.innerHTML = filtered.slice(0, 30).map(item => {
      const pm = pillMeta[item.group] || pillMeta.staff;
      return `
        <div class="flex items-start justify-between gap-2 p-2 rounded-xl bg-white border border-[#EAE4DC]">
          <div class="min-w-0">
            <span class="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold mr-1 ${pm.cls}">${pm.label}</span>
            <span class="text-[#2F3633]">${item.text}</span>
          </div>
          <span class="text-[11px] font-bold text-[#2C5C4E] shrink-0">${item.count} คน</span>
        </div>
      `;
    }).join('');
  };

  renderNoteItems('usageCustomList', sum.customs, 'ยังไม่มีข้อความระบุเพิ่มเติม');
  renderNoteItems('usageFutureList', sum.futures, 'ยังไม่มีข้อเสนอแนะหลักสูตรที่สนใจเรียนเพิ่มเติม');
}

function buildUsageImpactWorksheets() {
  const sum = computeUsageImpactSummary(usageReportRecords);
  const grandTotal = sum.rows.reduce((acc, r) => acc + r.total, 0);
  const wsMain = XLSX.utils.json_to_sheet(
    sum.rows.length
      ? sum.rows.map((r, i) => ({
          'ลำดับ': i + 1,
          'รูปแบบการนำไปใช้ประโยชน์': r.label,
          'บุคลากร (คน)': r.staff,
          'นักศึกษา (คน)': r.student,
          'ประชาชนทั่วไป (คน)': r.public,
          'รวมทั้ง 3 ประเภท (คน)': r.total,
          'ร้อยละ (%)': grandTotal > 0 ? Number(((r.total / grandTotal) * 100).toFixed(1)) : 0
        }))
      : [{ 'หมายเหตุ': 'ยังไม่มีข้อมูลการนำไปใช้ประโยชน์ในภาคเรียนนี้' }]
  );
  wsMain['!cols'] = [{ wch: 8 }, { wch: 44 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 18 }, { wch: 12 }];

  const gLbl = { staff: 'บุคลากร', student: 'นักศึกษา', public: 'ประชาชนทั่วไป' };
  const detailRows = [
    ...sum.customs.map((x, i) => ({ 'ประเภทข้อความ': 'การนำไปใช้ประโยชน์ (ระบุเอง)', 'กลุ่มเป้าหมาย': gLbl[x.group], 'ข้อความ': x.text, 'จำนวน (คน)': x.count })),
    ...sum.futures.map((x, i) => ({ 'ประเภทข้อความ': 'ความสนใจเรียนรู้เพิ่มเติม', 'กลุ่มเป้าหมาย': gLbl[x.group], 'ข้อความ': x.text, 'จำนวน (คน)': x.count }))
  ];
  const wsDetails = XLSX.utils.json_to_sheet(
    detailRows.length ? detailRows : [{ 'หมายเหตุ': 'ยังไม่มีข้อความเพิ่มเติม' }]
  );
  wsDetails['!cols'] = [{ wch: 28 }, { wch: 16 }, { wch: 52 }, { wch: 12 }];
  return { wsMain, wsDetails };
}

function exportUsageImpactExcel() {
  const { wsMain, wsDetails } = buildUsageImpactWorksheets();
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, 'การนำไปใช้ประโยชน์_3ประเภท');
  XLSX.utils.book_append_sheet(wb, wsDetails, 'ระบุเอง_และความสนใจเรียนต่อ');
  XLSX.writeFile(wb, `รายงานการนำไปใช้ประโยชน์_3ประเภท_AiPass_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

function exportDirectiveExcel() {
  const wb = XLSX.utils.book_new();
  if (aiPass9Datasets.all.rows.length) {
    ['all', 'staff', 'student', 'public'].forEach(k => {
      XLSX.utils.book_append_sheet(wb, buildAiPass9UnitWorksheet(k), AIPASS9_GROUP_META[k].sheetName);
    });
  }
  const wsArea = XLSX.utils.json_to_sheet(areaRankingRows.map((r, i) => ({
    'ลำดับ': i + 1,
    'หน่วยงาน': r.unit_name,
    'บุคลากรทั้งหมด': r.staff_total,
    'บุคลากรลงทะเบียนแล้ว': r.staff_registered,
    'เป้าหมายผู้เรียนจริง(หักเรือนจำ)': r.student_net_target,
    'ผู้เรียนลงทะเบียนแล้ว': r.student_registered,
    'ร้อยละผู้เรียน(%)': r.student_pct,
    'ประชาชนทั่วไป(คน)': r.public_registered,
    'คอร์สจบสะสม': r.courses_completed
  })));
  const wsTop10 = XLSX.utils.json_to_sheet(top10CourseRows.slice(0, 10).map((c, i) => ({
    'อันดับ': i + 1,
    'รหัสหลักสูตร': c.export_course_code,
    'ชื่อหลักสูตร': c.course_name,
    'ผู้จบรวม': c.total_graduates,
    'บุคลากร': c.staff_grads,
    'นักศึกษา': c.student_grads,
    'ประชาชน': c.public_grads
  })));
  const { wsMain: wsUsage, wsDetails: wsUsageDetail } = buildUsageImpactWorksheets();
  XLSX.utils.book_append_sheet(wb, wsArea, 'จัดอันดับ9หน่วยงาน');
  XLSX.utils.book_append_sheet(wb, wsTop10, 'Top10หลักสูตรยอดนิยม');
  XLSX.utils.book_append_sheet(wb, wsUsage, 'การนำไปใช้ประโยชน์_3ประเภท');
  XLSX.utils.book_append_sheet(wb, wsUsageDetail, 'ความสนใจเรียนเพิ่มเติม');
  XLSX.writeFile(wb, `รายงานสรุปผล_9หน่วยงาน_AiPass_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

// ======================== PAGE 3: 2-TIER VERIFICATION WORKFLOW ========================
function loadVerificationPage() {
  const access = getUserAccessScope();
  const distSel = document.getElementById('verifyDistrictSelect');
  const provTabBtn = document.getElementById('vtab-province');
  if (provTabBtn) provTabBtn.classList.toggle('hidden', access.isLocked);
  if (access.isLocked) switchVerifyTab('district');

  if (access.isLocked && access.lockedUnitId) {
    distSel.value = access.lockedUnitId;
    distSel.disabled = true;
  } else {
    distSel.disabled = false;
  }
  loadDistrictVerificationView();
  if (!access.isLocked) loadProvinceVerificationView();
}

function switchVerifyTab(tab) {
  document.getElementById('verify-panel-district').classList.toggle('hidden', tab !== 'district');
  document.getElementById('verify-panel-province').classList.toggle('hidden', tab !== 'province');
  document.getElementById('vtab-district').classList.toggle('active', tab === 'district');
  document.getElementById('vtab-province').classList.toggle('active', tab === 'province');
  if (tab === 'district') loadDistrictVerificationView();
  if (tab === 'province') loadProvinceVerificationView();
}

async function loadDistrictVerificationView() {
  const unitId = parseInt(document.getElementById('verifyDistrictSelect').value);
  if (!unitId) return;

  const access = getUserAccessScope();
  const subs = allSubdistricts.filter(s => s.unit_id === unitId && (!access.lockedSubId || String(s.subdistrict_id) === String(access.lockedSubId)));
  const [submRes, recRes, stfRes] = await Promise.all([
    db.from('unit_report_submissions').select('*').eq('term_id', activeTermId).eq('round_id', activeRoundId).eq('unit_id', unitId),
    fetchAllRows(() => db.from('learning_records').select('subdistrict_id, learner_type, learner_ref_id, cert_drive_url, record_mode').eq('term_id', activeTermId).eq('unit_id', unitId)),
    fetchAllRows(() => db.from('v_users_staff_public').select('subdistrict_id, aipass_score, aipass_lessons').eq('unit_id', unitId).eq('role', 'staff').eq('is_active', true))
  ]);

  const submMap = {};
  let districtSubm = null;
  (submRes.data || []).forEach(x => {
    if (x.scope_level === 'subdistrict' && x.subdistrict_id) submMap[x.subdistrict_id] = x;
    if (x.scope_level === 'district') districtSubm = x;
  });

  // นับยอดดิบรายตำบลจาก learning_records + users_staff
  const liveStats = {};
  subs.forEach(s => liveStats[s.subdistrict_id] = { people: new Set(), certs: 0, courses: 0, score: 0, lessons: 0 });

  (recRes.data || []).forEach(r => {
    if (r.subdistrict_id && liveStats[r.subdistrict_id]) {
      liveStats[r.subdistrict_id].people.add(`${r.learner_type}_${r.learner_ref_id}`);
      if (r.record_mode === 'course_completed') liveStats[r.subdistrict_id].courses++;
      if (r.cert_drive_url) liveStats[r.subdistrict_id].certs++;
    }
  });
  (stfRes.data || []).forEach(st => {
    if (st.subdistrict_id && liveStats[st.subdistrict_id]) {
      liveStats[st.subdistrict_id].score += Number(st.aipass_score || 0);
      liveStats[st.subdistrict_id].lessons += Number(st.aipass_lessons || 0);
    }
  });

  const isSuper = currentUser && currentUser.role === 'super_admin';
  const isThisDistrict = currentUser && currentUser.role === 'district_admin' && currentUser.unit_id === unitId;
  const canVerify = isSuper || isThisDistrict;

  let requiredCount = 0, verifiedCount = 0;
  const unverifiedNames = [];
  let sumPeople = 0, sumScore = 0, sumCerts = 0, sumCourses = 0, sumLessons = 0;

  const statusPill = (st) => {
    const map = {
      not_submitted: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-500">ยังไม่ส่ง</span>',
      draft: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-[#FEF7E6] text-[#9E6B1E]">ร่าง</span>',
      submitted: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-[#EEF3FA] text-[#385A8C] font-medium">ส่งแล้ว รอตรวจ</span>',
      revision_requested: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-[#FDF0EC] text-[#B55941] font-medium">ส่งกลับแก้ไข</span>',
      verified: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-[#EBF4F0] text-[#2C5C4E] font-semibold">✓ ตรวจแล้ว</span>'
    };
    return map[st] || map.not_submitted;
  };

  const tbody = document.getElementById('verifySubdistrictBody');
  tbody.innerHTML = subs.map((s, idx) => {
    const subRecord = submMap[s.subdistrict_id];
    const st = subRecord ? subRecord.status : 'not_submitted';
    const ls = liveStats[s.subdistrict_id];
    const peopleCnt = subRecord ? Math.max(subRecord.total_participants, ls.people.size) : ls.people.size;
    const scoreSum = subRecord ? Math.max(subRecord.total_score, ls.score) : ls.score;
    const certCnt = subRecord ? Math.max(subRecord.total_certs, ls.certs) : ls.certs;
    const courseCnt = subRecord ? Math.max(subRecord.total_courses, ls.courses) : ls.courses;

    if (s.is_collectable) {
      requiredCount++;
      if (st === 'verified') verifiedCount++;
      else unverifiedNames.push(s.subdistrict_name);
    }

    sumPeople += peopleCnt; sumScore += scoreSum; sumCerts += certCnt; sumCourses += courseCnt; sumLessons += ls.lessons;

    const isOwnTambon = currentUser && currentUser.role === 'subdistrict_admin' && currentUser.subdistrict_id === s.subdistrict_id;
    let specialBadge = '';
    if (s.subdistrict_type === 'prison') specialBadge = '<span class="ml-1.5 px-2 py-0.5 rounded-full text-[10px] bg-[#FDF0EC] text-[#B55941]">เรือนจำ • งดเก็บข้อมูล</span>';
    if (s.subdistrict_type === 'vocational_special') specialBadge = '<span class="ml-1.5 px-2 py-0.5 rounded-full text-[10px] bg-[#F4F0FA] text-[#644891]">ปวช. • อำเภอลี้บันทึก</span>';

    let actionBtns = '<span class="text-xs text-gray-400">-</span>';
    if (!s.is_collectable) {
      actionBtns = '<span class="text-[11px] text-[#B55941]">แยกยอดอัตโนมัติ</span>';
    } else if (canVerify) {
      actionBtns = `
        <div class="flex items-center justify-center gap-1.5 flex-wrap">
          <button onclick="verifySubdistrictReport(${unitId}, ${s.subdistrict_id}, '${s.subdistrict_name}', 'verified', ${peopleCnt}, ${scoreSum}, ${certCnt}, ${courseCnt}, ${ls.lessons})" class="px-2.5 py-1 rounded-lg bg-[#3D7A68] text-white text-[11px] font-medium hover:bg-[#2C5C4E]">✓ ตรวจผ่าน</button>
          <button onclick="verifySubdistrictReport(${unitId}, ${s.subdistrict_id}, '${s.subdistrict_name}', 'revision_requested', ${peopleCnt}, ${scoreSum}, ${certCnt}, ${courseCnt}, ${ls.lessons})" class="px-2.5 py-1 rounded-lg bg-[#FDF0EC] text-[#B55941] border border-[#F5DCD3] text-[11px] font-medium hover:bg-[#FADFD7]">ส่งกลับแก้</button>
        </div>
      `;
    } else if (isOwnTambon) {
      actionBtns = `
        <button onclick="submitSubdistrictReport(${unitId}, ${s.subdistrict_id}, '${s.subdistrict_name}', ${peopleCnt}, ${scoreSum}, ${certCnt}, ${courseCnt}, ${ls.lessons})" class="px-3 py-1 rounded-lg bg-[#3D7A68] text-white text-[11px] font-medium hover:bg-[#2C5C4E]">ส่งรายงานให้อำเภอตรวจ</button>
      `;
    }

    const noteLine = subRecord && subRecord.review_note
      ? `<p class="text-[11px] text-[#B55941] mt-0.5">หมายเหตุ: ${subRecord.review_note}</p>`
      : '';

    return `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 text-center text-xs text-[#6E7B75]">${idx + 1}</td>
        <td class="px-3 py-2.5">
          <p class="font-medium text-[#2F3633]">${s.subdistrict_name}${specialBadge}</p>
          ${noteLine}
        </td>
        <td class="px-3 py-2.5 text-center">${peopleCnt.toLocaleString()}</td>
        <td class="px-3 py-2.5 text-center">${scoreSum.toLocaleString()}</td>
        <td class="px-3 py-2.5 text-center">${certCnt.toLocaleString()}</td>
        <td class="px-3 py-2.5 text-center font-semibold text-[#2C5C4E]">${courseCnt.toLocaleString()}</td>
        <td class="px-3 py-2.5 text-center">${statusPill(s.is_collectable ? st : 'verified')}</td>
        <td class="px-3 py-2.5 text-center">${actionBtns}</td>
      </tr>
    `;
  }).join('');

  // คำนวณ Strict Gate: ปลดล็อกปุ่มส่งจังหวัดเฉพาะเมื่อตรวจผ่าน 100%
  const allVerified = requiredCount > 0 && verifiedCount === requiredCount;
  const pct = requiredCount > 0 ? Math.round((verifiedCount / requiredCount) * 100) : 0;

  districtVerifyCache = {
    unitId,
    canSubmit: allVerified && canVerify,
    totalStats: { people: sumPeople, score: sumScore, certs: sumCerts, courses: sumCourses, lessons: sumLessons }
  };

  const gateBanner = document.getElementById('verifyGateBanner');
  const gateTitle = document.getElementById('verifyGateTitle');
  const gateBadge = document.getElementById('verifyGateBadge');
  const gateBar = document.getElementById('verifyGateBar');
  const gateHint = document.getElementById('verifyGateHint');
  const submitBtn = document.getElementById('btnDistrictSubmitToProvince');

  gateBar.style.width = `${pct}%`;
  gateBadge.textContent = `ตรวจผ่านแล้ว ${verifiedCount} / ${requiredCount} หน่วย (${pct}%)`;

  if (allVerified) {
    gateBanner.className = 'p-4 rounded-2xl border bg-[#EBF4F0]/60 border-[#C6DFD5] space-y-2';
    gateBadge.className = 'px-3 py-1 rounded-full text-xs font-semibold bg-[#3D7A68] text-white';
    gateTitle.textContent = districtSubm && districtSubm.status === 'verified'
      ? '✓ อำเภอตรวจครบทุกตำบล และจังหวัดตรวจรับรองเรียบร้อยแล้ว'
      : '✓ ตรวจรับรองตำบลครบ 100% แล้ว! ปลดล็อกปุ่มส่งสถานะขึ้นจังหวัดเรียบร้อย';
    gateHint.textContent = districtSubm && districtSubm.certifier_name
      ? `ส่งล่าสุดโดย: ${districtSubm.certifier_name} (${districtSubm.certifier_position || '-'})`
      : 'กดปุ่มสีเขียวด้านขวาบนเพื่อส่งข้อความ "ตรวจแล้ว" ขึ้นไปยังระดับจังหวัด';
    submitBtn.disabled = !canVerify;
  } else {
    gateBanner.className = 'p-4 rounded-2xl border bg-[#FDF0EC]/70 border-[#F2C3B5] space-y-2';
    gateBadge.className = 'px-3 py-1 rounded-full text-xs font-semibold bg-[#E07A5F] text-white';
    gateTitle.textContent = '🔒 ปุ่มส่งจังหวัดถูกล็อก: กรุณาตรวจรับรองตำบลในสังกัดให้ครบทุกหน่วยก่อน';
    gateHint.textContent = `หน่วยที่ยังไม่ตรวจผ่าน (${unverifiedNames.length} แห่ง): ${unverifiedNames.slice(0, 6).join(', ')}${unverifiedNames.length > 6 ? ' ...' : ''}`;
    submitBtn.disabled = true;
  }
}

async function submitSubdistrictReport(unitId, subId, subName, people, score, certs, courses, lessons) {
  const { value: certifier } = await Swal.fire({
    title: `ส่งรายงาน ${subName} ให้อำเภอตรวจ`,
    html: `
      <div class="text-left text-xs space-y-2.5">
        <p class="bg-[#FAF8F5] p-2.5 rounded-xl border">ยอดที่ดึงจากระบบ: ผู้เข้าอบรม <strong>${people}</strong> คน | คอร์สจบ <strong>${courses}</strong> | ใบรับรอง <strong>${certs}</strong></p>
        <input id="sub-cert-name" class="w-full px-3 py-2 border rounded-xl" value="${sessionOperator ? sessionOperator.full_name : (currentUser ? currentUser.full_name : '')}" placeholder="ชื่อผู้รับรองข้อมูล">
        <input id="sub-cert-pos" class="w-full px-3 py-2 border rounded-xl" value="${sessionOperator ? sessionOperator.position : (currentUser ? (currentUser.position || '') : '')}" placeholder="ตำแหน่งผู้รับรอง">
      </div>
    `,
    confirmButtonText: 'ยืนยันส่งรายงาน',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => ({
      name: document.getElementById('sub-cert-name').value.trim() || 'ผู้รายงานตำบล',
      pos: document.getElementById('sub-cert-pos').value.trim() || 'ครู ศกร.ระดับตำบล'
    })
  });
  if (!certifier) return;

  const { error } = await db.from('unit_report_submissions').upsert([{
    term_id: activeTermId,
    round_id: activeRoundId,
    scope_level: 'subdistrict',
    unit_id: unitId,
    subdistrict_id: subId,
    status: 'submitted',
    total_participants: people,
    total_score: score,
    total_certs: certs,
    total_courses: courses,
    total_lessons: lessons,
    certifier_name: certifier.name,
    certifier_position: certifier.pos,
    submitted_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  }], { onConflict: 'term_id,round_id,scope_level,unit_id,subdistrict_key' });

  if (error) { Swal.fire({ icon: 'error', title: 'ส่งรายงานไม่สำเร็จ', text: error.message }); return; }
  await writeAuditLog('audit', 'ตำบลส่งรายงาน', `${subName} ส่งรายงานให้อำเภอตรวจ`);
  await loadDistrictVerificationView();
  Swal.fire({ icon: 'success', title: 'ส่งรายงานเรียบร้อยแล้ว!', timer: 1300, showConfirmButton: false });
}

async function verifySubdistrictReport(unitId, subId, subName, newStatus, people, score, certs, courses, lessons) {
  let reviewNote = null;
  if (newStatus === 'revision_requested') {
    const { value: note } = await Swal.fire({
      title: `ส่งกลับแก้ไข: ${subName}`,
      input: 'textarea',
      inputLabel: 'ระบุรายละเอียดที่ให้ตำบลแก้ไข',
      inputPlaceholder: 'เช่น ตรวจสอบยอดใบรับรองหรือชื่อหลักสูตรเพิ่มเติม...',
      showCancelButton: true,
      confirmButtonText: 'ยืนยันส่งกลับแก้ไข',
      confirmButtonColor: '#E07A5F',
      cancelButtonText: 'ยกเลิก'
    });
    if (note === undefined) return;
    reviewNote = note || 'กรุณาตรวจสอบข้อมูลเพิ่มเติม';
  }

  const { error } = await db.from('unit_report_submissions').upsert([{
    term_id: activeTermId,
    round_id: activeRoundId,
    scope_level: 'subdistrict',
    unit_id: unitId,
    subdistrict_id: subId,
    status: newStatus,
    total_participants: people,
    total_score: score,
    total_certs: certs,
    total_courses: courses,
    total_lessons: lessons,
    review_note: reviewNote,
    verified_at: newStatus === 'verified' ? new Date().toISOString() : null,
    verified_by: currentUser ? currentUser.username : 'admin',
    updated_at: new Date().toISOString()
  }], { onConflict: 'term_id,round_id,scope_level,unit_id,subdistrict_key' });

  if (error) { Swal.fire({ icon: 'error', title: 'อัปเดตสถานะไม่สำเร็จ', text: error.message }); return; }
  await writeAuditLog('audit', newStatus === 'verified' ? 'อำเภอตรวจผ่านตำบล' : 'อำเภอส่งกลับแก้ตำบล', `${subName} -> ${newStatus}`);
  await loadDistrictVerificationView();
  Swal.fire({ icon: 'success', title: newStatus === 'verified' ? `ตรวจผ่าน ${subName} แล้ว` : `ส่งกลับแก้ไข ${subName} แล้ว`, timer: 1200, showConfirmButton: false });
}

async function submitDistrictToProvince() {
  if (!districtVerifyCache.canSubmit) {
    Swal.fire({ icon: 'warning', title: 'ยังไม่สามารถส่งจังหวัดได้', text: 'อำเภอต้องตรวจรับรองทุกตำบลในสังกัดให้ครบ 100% ก่อน', confirmButtonColor: '#E07A5F' });
    return;
  }

  const u = allUnits.find(x => x.unit_id === districtVerifyCache.unitId);
  const st = districtVerifyCache.totalStats;

  const { value: cert } = await Swal.fire({
    title: `ยืนยันส่งสถานะ "ตรวจแล้ว" ขึ้นจังหวัด`,
    html: `
      <div class="text-left text-xs space-y-2.5">
        <p class="bg-[#EBF4F0] text-[#2C5C4E] p-3 rounded-xl font-medium">${u ? u.unit_name : ''} — ตรวจตำบลครบ 100% แล้ว<br>ผู้เข้าอบรม ${st.people} คน • คอร์สจบ ${st.courses} • ใบรับรอง ${st.certs}</p>
        <div>
          <label class="block text-gray-600 mb-1">ชื่อ-สกุล ผู้รับรองระดับอำเภอ *</label>
          <input id="dist-cert-name" class="w-full px-3 py-2 border rounded-xl" value="${sessionOperator ? sessionOperator.full_name : (currentUser ? currentUser.full_name : '')}">
        </div>
        <div>
          <label class="block text-gray-600 mb-1">ตำแหน่ง *</label>
          <input id="dist-cert-pos" class="w-full px-3 py-2 border rounded-xl" value="${sessionOperator ? sessionOperator.position : (currentUser ? (currentUser.position || '') : '')}">
        </div>
      </div>
    `,
    confirmButtonText: 'ยืนยันส่งรายงานขึ้นจังหวัด',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const name = document.getElementById('dist-cert-name').value.trim();
      const pos = document.getElementById('dist-cert-pos').value.trim();
      if (!name) { Swal.showValidationMessage('กรุณาระบุชื่อผู้รับรอง'); return false; }
      return { name, pos };
    }
  });
  if (!cert) return;

  const { error } = await db.from('unit_report_submissions').upsert([{
    term_id: activeTermId,
    round_id: activeRoundId,
    scope_level: 'district',
    unit_id: districtVerifyCache.unitId,
    subdistrict_id: null,
    status: 'submitted',
    total_participants: st.people,
    total_score: st.score,
    total_certs: st.certs,
    total_courses: st.courses,
    total_lessons: st.lessons,
    certifier_name: cert.name,
    certifier_position: cert.pos,
    submitted_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  }], { onConflict: 'term_id,round_id,scope_level,unit_id,subdistrict_key' });

  if (error) { Swal.fire({ icon: 'error', title: 'ส่งรายงานไม่สำเร็จ', text: error.message }); return; }
  await writeAuditLog('audit', 'อำเภอส่งรายงานขึ้นจังหวัด', `${u ? u.unit_name : ''} ส่งสถานะตรวจแล้วครบทุกตำบลขึ้นจังหวัด`);
  await loadDistrictVerificationView();
  await loadProvinceVerificationView();
  Swal.fire({ icon: 'success', title: 'ส่งสถานะ "ตรวจแล้ว" ขึ้นจังหวัดสำเร็จ!', confirmButtonColor: '#3D7A68' });
}

async function loadProvinceVerificationView() {
  const [gateRes, submRes] = await Promise.all([
    db.from('v_district_verification_gate').select('*').eq('term_id', activeTermId).eq('round_id', activeRoundId),
    db.from('unit_report_submissions').select('*').eq('term_id', activeTermId).eq('round_id', activeRoundId).eq('scope_level', 'district')
  ]);

  const gateMap = {};
  (gateRes.data || []).forEach(g => gateMap[g.unit_id] = g);
  const submMap = {};
  (submRes.data || []).forEach(s => submMap[s.unit_id] = s);
  const isSuper = currentUser && currentUser.role === 'super_admin';

  const pillMap = {
    not_submitted: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-500">ยังไม่ส่ง</span>',
    submitted: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-[#EEF3FA] text-[#385A8C] font-medium">อำเภอตรวจครบ • รอจังหวัดตรวจ</span>',
    revision_requested: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-[#FDF0EC] text-[#B55941] font-medium">จังหวัดส่งกลับแก้ไข</span>',
    verified: '<span class="px-2.5 py-0.5 rounded-full text-[11px] bg-[#EBF4F0] text-[#2C5C4E] font-semibold">✓ จังหวัดตรวจแล้ว</span>'
  };

  const tbody = document.getElementById('verifyProvinceBody');
  tbody.innerHTML = allUnits.map(u => {
    const g = gateMap[u.unit_id];
    const s = submMap[u.unit_id];
    const st = s ? s.status : 'not_submitted';
    const progressText = u.unit_type === 'province'
      ? '<span class="text-xs text-[#6E7B75]">ระดับจังหวัด</span>'
      : (g ? `<span class="font-semibold ${g.can_submit_to_province ? 'text-[#2C5C4E]' : 'text-[#B55941]'}">${g.verified_subdistricts} / ${g.required_subdistricts}</span>` : '-');

    const actions = (isSuper && s)
      ? `<div class="flex items-center justify-center gap-1.5">
          <button onclick="verifyDistrictAtProvince(${s.submission_id}, '${u.unit_name}', 'verified')" class="px-2.5 py-1 rounded-lg bg-[#3D7A68] text-white text-[11px] hover:bg-[#2C5C4E]">อนุมัติ</button>
          <button onclick="verifyDistrictAtProvince(${s.submission_id}, '${u.unit_name}', 'revision_requested')" class="px-2.5 py-1 rounded-lg bg-[#FDF0EC] text-[#B55941] text-[11px] border border-[#F5DCD3]">ส่งกลับ</button>
        </div>`
      : '<span class="text-xs text-gray-400">-</span>';

    return `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 text-xs text-[#6E7B75]">${u.unit_code}</td>
        <td class="px-3 py-2.5 font-medium text-[#2F3633]">${u.unit_name}</td>
        <td class="px-3 py-2.5 text-center">${progressText}</td>
        <td class="px-3 py-2.5 text-center">${pillMap[st] || pillMap.not_submitted}</td>
        <td class="px-3 py-2.5 text-center">${s ? Number(s.total_participants).toLocaleString() : 0}</td>
        <td class="px-3 py-2.5 text-center">${s ? Number(s.total_certs).toLocaleString() : 0}</td>
        <td class="px-3 py-2.5 text-center font-bold text-[#2C5C4E]">${s ? Number(s.total_courses).toLocaleString() : 0}</td>
        <td class="px-3 py-2.5 text-center text-xs text-[#6E7B75]">${s?.certifier_name || '-'}</td>
        <td class="px-3 py-2.5 text-center">${actions}</td>
      </tr>
    `;
  }).join('');
}

async function verifyDistrictAtProvince(submissionId, unitName, newStatus) {
  const { error } = await db.from('unit_report_submissions').update({
    status: newStatus,
    verified_at: newStatus === 'verified' ? new Date().toISOString() : null,
    verified_by: currentUser ? currentUser.username : 'admin_lpn',
    updated_at: new Date().toISOString()
  }).eq('submission_id', submissionId);

  if (error) { Swal.fire({ icon: 'error', title: 'เกิดข้อผิดพลาด', text: error.message }); return; }
  await writeAuditLog('audit', 'จังหวัดตรวจรับรองอำเภอ', `${unitName} -> ${newStatus}`);
  await loadProvinceVerificationView();
  Swal.fire({ icon: 'success', title: `อัปเดตสถานะ ${unitName} เรียบร้อย`, timer: 1200, showConfirmButton: false });
}

async function exportOfficeSummaryExcel() {
  const { data } = await db.from('v_area_rankings').select('*').eq('term_id', activeTermId);
  const rows = (data || []).map(r => ({
    'รหัสหน่วยงาน': r.unit_code,
    'หน่วยงาน': r.unit_name,
    'บุคลากรลงทะเบียน(คน)': r.staff_registered,
    'คะแนนรวมบุคลากร': r.staff_score,
    'ผู้เรียนลงทะเบียน(คน)': r.student_registered,
    'ประชาชนทั่วไป(คน)': r.public_registered,
    'จำนวนคอร์สจบ': r.courses_completed,
    'จำนวนใบรับรอง': r.certs_attached
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'รายงานสำนักงาน_9หน่วย');
  XLSX.writeFile(wb, `รายงานของสำนักงาน_จังหวัดลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

// ======================== PAGE 4: E-PORTFOLIO A4 ========================
function clearPortfolioView(emptyMsg = 'ยังไม่มีรายการหลักสูตรที่บันทึกจบ') {
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt('pf-name', '-');
  setTxt('pf-position', '-');
  setTxt('pf-category', '-');
  setTxt('pf-unit', '-');
  setTxt('pf-dole', '-');
  setTxt('pf-gemini', '-');
  setTxt('pf-score', '0');
  setTxt('pf-courses-cnt', '0');
  setTxt('pf-hours-sum', '0.00');
  setTxt('pf-certs-cnt', '0');
  setTxt('pf-sign-name', '-');
  setTxt('pf-sign-pos', '-');
  const tbody = document.getElementById('pf-table-body');
  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-center py-6 text-[#6E7B75]">${emptyMsg}</td></tr>`;
  }
}

async function loadPortfolioStaffList() {
  const sel = document.getElementById('portfolioStaffSelect');
  if (!canViewPersonalNames()) {
    portfolioStaffList = [];
    if (sel) {
      sel.innerHTML = '<option value="">🔒 กรุณาเข้าสู่ระบบเพื่อดูแฟ้มผลงานรายบุคคล (PDPA)</option>';
      sel.disabled = true;
    }
    clearPortfolioView('กรุณาเข้าสู่ระบบเพื่อดูแฟ้มผลงานรายบุคคล');
    const tbody = document.getElementById('pf-table-body');
    if (tbody) tbody.innerHTML = renderPdpaLockRowHtml(5, 'แฟ้มผลงานรายบุคคล');
    return;
  }

  const role = currentUser.role;
  const { data } = await fetchAllRows(() => {
    let q = db.from('v_users_staff_public').select('*').eq('is_active', true).order('full_name');
    if (role === 'staff') {
      q = q.eq('staff_id', currentUser.staff_id);
    } else if (role === 'district_admin') {
      q = q.eq('role', 'staff').eq('unit_id', currentUser.unit_id);
    } else if (role === 'subdistrict_admin') {
      q = q.eq('role', 'staff').eq('unit_id', currentUser.unit_id);
      if (currentUser.subdistrict_id) q = q.eq('subdistrict_id', currentUser.subdistrict_id);
    } else if (role === 'super_admin') {
      q = q.eq('role', 'staff');
    } else {
      q = q.eq('staff_id', -1);
    }
    return q;
  });

  portfolioStaffList = (data || []).filter(u => {
    if (role === 'staff') return String(u.staff_id) === String(currentUser.staff_id);
    if (role === 'district_admin') return u.role === 'staff' && String(u.unit_id) === String(currentUser.unit_id);
    if (role === 'subdistrict_admin') {
      return u.role === 'staff'
        && String(u.unit_id) === String(currentUser.unit_id)
        && String(u.subdistrict_id || '') === String(currentUser.subdistrict_id || '');
    }
    if (role === 'super_admin') return u.role === 'staff';
    return false;
  });

  if (!sel) return;
  sel.disabled = (role === 'staff');

  if (!portfolioStaffList.length) {
    const emptyLabel = role === 'subdistrict_admin'
      ? '— ไม่พบรายชื่อบุคลากรใน ศกร.ระดับตำบลนี้ —'
      : '— ยังไม่มีข้อมูลบุคลากรในขอบเขตสิทธิ์ของคุณ —';
    sel.innerHTML = `<option value="">${emptyLabel}</option>`;
    clearPortfolioView(emptyLabel);
    return;
  }

  sel.innerHTML = portfolioStaffList.map(s => {
    const u = allUnits.find(x => x.unit_id === s.unit_id);
    const unitSuffix = role === 'super_admin' && u ? ` · ${u.unit_name.replace('สกร.ระดับอำเภอ', 'อ.')}` : '';
    return `<option value="${s.staff_id}">${s.full_name} (${s.position || 'บุคลากร'}${unitSuffix})</option>`;
  }).join('');
  renderStaffPortfolio();
}

async function renderStaffPortfolio() {
  const staffId = parseInt(document.getElementById('portfolioStaffSelect').value);
  const staff = portfolioStaffList.find(s => s.staff_id === staffId);
  if (!staff) return;

  const u = allUnits.find(x => x.unit_id === staff.unit_id);
  const sub = allSubdistricts.find(x => x.subdistrict_id === staff.subdistrict_id);

  const doleLabel = {
    registered_new: 'สมัคร DOLE LD ใหม่ด้วย ThaID เรียบร้อยแล้ว',
    registered_previously: 'สมัคร DOLE LD ไปก่อนหน้านี้เรียบร้อยแล้ว',
    registered_consented: 'สมัครผ่าน ThaID และยินยอมครบ 4 ข้อแล้ว',
    registered_skipped: 'สมัครแล้ว (กดข้ามขั้นตอนนี้)',
    not_registered: 'ยังไม่ได้สมัคร DOLE LD'
  };
  const gemLabel = {
    active: 'ได้รับสิทธิ์และใช้งานแล้ว',
    pending_activation: 'ยืนยันรับสิทธิ์แล้ว (รอเปิดใช้งาน)',
    collecting_points: 'สมัคร Ai Pass แล้ว กำลังเก็บคะแนนครบ 1,000 คะแนน เพื่อกดรับสิทธิ์',
    waiting_aipass_account: 'รอเปิดบัญชี TH AI Passport ก่อน (ยังไม่สามารถเก็บคะแนน/รับสิทธิ์ได้)',
    not_registered: 'ยังไม่ได้รับสิทธิ์'
  };

  document.getElementById('pf-print-date').textContent = new Date().toLocaleDateString('th-TH', { year: 'numeric', month: 'long', day: 'numeric' });
  document.getElementById('pf-name').textContent = staff.full_name;
  document.getElementById('pf-position').textContent = staff.position || '-';
  document.getElementById('pf-category').textContent = staff.staff_category || '-';
  document.getElementById('pf-unit').textContent = (u ? u.unit_name : '-') + (sub ? ` / ต.${sub.subdistrict_name}` : '');
  document.getElementById('pf-dole').textContent = doleLabel[staff.dole_ld_status] || '-';
  document.getElementById('pf-gemini').textContent = gemLabel[getEffectiveGeminiStatus(staff, 'staff')] || '-';
  document.getElementById('pf-score').textContent = Number(staff.aipass_score || 0).toLocaleString();
  document.getElementById('pf-sign-name').textContent = staff.full_name;
  document.getElementById('pf-sign-pos').textContent = staff.position || 'ผู้รายงาน';

  const { data: recs } = await db
    .from('learning_records')
    .select('*, master_courses(course_name, learning_hours, export_course_code)')
    .eq('learner_type', 'staff')
    .eq('learner_ref_id', staff.staff_id)
    .eq('record_mode', 'course_completed')
    .order('created_at', { ascending: false });

  const list = recs || [];
  let sumHours = 0, certCount = 0;
  list.forEach(r => {
    sumHours += Number(r.master_courses?.learning_hours || 0);
    if (r.cert_drive_url) certCount++;
  });

  document.getElementById('pf-courses-cnt').textContent = list.length.toLocaleString();
  document.getElementById('pf-hours-sum').textContent = sumHours.toFixed(2);
  document.getElementById('pf-certs-cnt').textContent = certCount.toLocaleString();

  const tbody = document.getElementById('pf-table-body');
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center py-6 text-[#6E7B75]">ยังไม่มีรายการหลักสูตรที่บันทึกจบสำหรับบุคลากรท่านนี้</td></tr>';
    return;
  }
  tbody.innerHTML = list.map((r, i) => `
    <tr>
      <td class="px-3 py-2 text-center">${i + 1}</td>
      <td class="px-3 py-2 font-medium">${r.master_courses ? r.master_courses.course_name : '-'}</td>
      <td class="px-3 py-2 text-center">${r.master_courses ? r.master_courses.learning_hours : 0}</td>
      <td class="px-3 py-2">${r.usage_custom || r.usage_choice || '-'}</td>
      <td class="px-3 py-2 text-center">
        ${r.cert_drive_url ? `<a href="${r.cert_drive_url}" target="_blank" class="text-[#3D7A68] underline font-medium">เปิดดูใบรับรอง</a>` : '<span class="text-gray-400">-</span>'}
      </td>
    </tr>
  `).join('');
}

// ======================== PAGE 8: USER & PASSWORD MANAGEMENT (ADMIN) ========================
function ensureUsersToolbarDistributeButton() {
  if (document.getElementById('btnExportDistrictAccountsPack')) return;
  const pageUsers = document.getElementById('page-users');
  if (!pageUsers) return;
  const expBtn = Array.from(pageUsers.querySelectorAll('button')).find(b =>
    (b.getAttribute('onclick') || '').includes('exportUsersListExcel')
  );
  if (!expBtn || !expBtn.parentElement) return;

  const distBtn = document.createElement('button');
  distBtn.id = 'btnExportDistrictAccountsPack';
  distBtn.type = 'button';
  distBtn.onclick = openExportDistrictAccountsModal;
  distBtn.className = 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#2C5C4E] text-white text-xs font-medium hover:bg-[#1E4338] transition shadow-xs whitespace-nowrap';
  distBtn.innerHTML = '📦 ส่งออกไฟล์แจกอำเภอ (Username/Password)';
  expBtn.parentElement.insertBefore(distBtn, expBtn.nextSibling);
}

function syncUsersRoleFilterForScope() {
  try {
    const searchEl = document.getElementById('userSearchInput');
    if (searchEl) {
      searchEl.setAttribute('autocomplete', 'off');
      searchEl.setAttribute('name', 'user_search_filter_no_autofill');
    }

    const roleSel = document.getElementById('userRoleFilter');
    const isDist = currentUser && currentUser.role === 'district_admin';
    if (roleSel) {
      Array.from(roleSel.options).forEach(opt => {
        if (opt.value === 'super_admin') {
          opt.hidden = isDist;
          opt.disabled = isDist;
        }
      });
      if (isDist && roleSel.value === 'super_admin') roleSel.value = '';
    }

    // แสดงแถบแจ้งขอบเขตสิทธิ์ระดับอำเภอเหนือการ์ดตาราง (ตรวจสอบ parentElement ป้องกัน DOMException)
    const pageUsers = document.getElementById('page-users');
    if (!pageUsers) return;
    let banner = document.getElementById('users-district-scope-banner');
    if (isDist) {
      const ownUnit = allUnits.find(u => String(u.unit_id) === String(currentUser.unit_id));
      const unitLabel = ownUnit ? ownUnit.unit_name : 'อำเภอของตนเอง';
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'users-district-scope-banner';
        banner.className = 'mb-3 p-3 rounded-2xl bg-[#EEFAF5] border border-[#C6ECDC] text-xs text-[#1B4E3C] flex flex-wrap items-center justify-between gap-2';
        const tableCard = document.getElementById('userSearchInput')?.closest('.bg-white')
          || document.getElementById('usersTableBody')?.closest('.bg-white');
        if (tableCard && tableCard.parentElement) {
          tableCard.parentElement.insertBefore(banner, tableCard);
        } else {
          pageUsers.prepend(banner);
        }
      }
      banner.innerHTML = `<span>🔒 <strong>สิทธิ์แอดมินระดับอำเภอ (${unitLabel}):</strong> สามารถเพิ่ม รีเซ็ตรหัสผ่าน และเปิด/ปิดใช้งานบัญชีในสังกัด ${unitLabel} ได้ (การลบบัญชีรายชื่อสงวนสิทธิ์เฉพาะแอดมินจังหวัดเท่านั้น)</span>`;
      banner.classList.remove('hidden');
    } else if (banner) {
      banner.classList.add('hidden');
    }
  } catch (e) {
    console.warn('syncUsersRoleFilterForScope skipped:', e.message);
  }
}

function clearUsersSearchFilter() {
  const searchEl = document.getElementById('userSearchInput');
  const roleSel = document.getElementById('userRoleFilter');
  if (searchEl) searchEl.value = '';
  if (roleSel) roleSel.value = '';
  renderUsersTable();
}

async function loadUsersManagement() {
  if (!currentUser || !['super_admin', 'district_admin'].includes(currentUser.role)) return;
  ensureUsersToolbarDistributeButton();
  syncUsersRoleFilterForScope();
  const isDist = currentUser.role === 'district_admin';
  const targetUnitId = currentUser.unit_id ? parseInt(currentUser.unit_id, 10) : null;
  const { data, error } = await fetchAllRows(() => {
    let query = db.from('v_users_staff_public').select('*').order('role').order('username');
    if (isDist && targetUnitId) {
      query = query.eq('unit_id', targetUnitId).neq('role', 'super_admin');
    }
    return query;
  });
  if (error) {
    console.error('loadUsersManagement error:', error);
  }
  manageUsersList = (data || []).filter(u => !isDist || (String(u.unit_id) === String(currentUser.unit_id) && u.role !== 'super_admin'));
  renderUsersTable();
}

function renderUsersTable() {
  const searchEl = document.getElementById('userSearchInput');
  const roleSel = document.getElementById('userRoleFilter');
  const kw = (searchEl?.value || '').toLowerCase().trim();
  const rf = roleSel?.value || '';
  const roleLabel = { super_admin: 'แอดมินจังหวัด', district_admin: 'แอดมินอำเภอ', subdistrict_admin: 'ผู้ดูแล ศกร.ระดับตำบล', staff: 'บุคลากร' };

  const filtered = manageUsersList.filter(u => {
    const unit = allUnits.find(x => x.unit_id === u.unit_id);
    const sub = allSubdistricts.find(x => x.subdistrict_id === u.subdistrict_id);
    const mKw = !kw
      || (u.username || '').toLowerCase().includes(kw)
      || (u.full_name || '').toLowerCase().includes(kw)
      || (u.position || '').toLowerCase().includes(kw)
      || (sub?.subdistrict_name || '').toLowerCase().includes(kw)
      || (unit?.unit_name || '').toLowerCase().includes(kw);
    const mRole = !rf || u.role === rf;
    return mKw && mRole;
  });

  const tbody = document.getElementById('usersTableBody');
  const tbl = tbody?.closest('table');
  if (tbl) {
    if (tbl.parentElement) tbl.parentElement.classList.add('overflow-x-auto');
    tbl.querySelectorAll('thead th').forEach(th => {
      th.classList.add('whitespace-nowrap');
      th.style.whiteSpace = 'nowrap';
    });
  }
  if (!filtered.length) {
    const hasTotal = manageUsersList.length > 0;
    tbody.innerHTML = hasTotal
      ? `<tr><td colspan="6" class="px-4 py-8 text-center text-xs text-[#6E7B75]">
           ไม่พบบัญชีที่ตรงกับเงื่อนไขการค้นหา${kw ? ` ("${kw.replace(/</g, '&lt;')}")` : ''} จากทั้งหมด <strong>${manageUsersList.length.toLocaleString()}</strong> บัญชี
           <button type="button" onclick="clearUsersSearchFilter()" class="ml-2 px-3 py-1 rounded-lg bg-[#EBF4F0] text-[#2C5C4E] font-medium hover:bg-[#D4EAE0]">ล้างคำค้นหา</button>
         </td></tr>`
      : '<tr><td colspan="6" class="px-4 py-8 text-center text-xs text-[#6E7B75]">ไม่พบรายชื่อบัญชีผู้ใช้งานในขอบเขตสิทธิ์นี้</td></tr>';
    return;
  }
  tbody.innerHTML = filtered.map(u => {
    const unit = allUnits.find(x => x.unit_id === u.unit_id);
    const sub = allSubdistricts.find(x => x.subdistrict_id === u.subdistrict_id);
    return `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 font-mono text-xs font-semibold text-[#2C5C4E] whitespace-nowrap" style="white-space:nowrap;">${u.username}</td>
        <td class="px-3 py-2.5 min-w-[200px]">
          <p class="font-medium text-[#2F3633] leading-snug">${u.full_name}</p>
          <p class="text-[11px] text-[#6E7B75] mt-0.5">${u.position || '-'}</p>
        </td>
        <td class="px-3 py-2.5 text-center text-xs whitespace-nowrap" style="white-space:nowrap;">
          <span class="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#FAF8F5] border border-[#EAE4DC] text-[#4A5550] font-medium whitespace-nowrap" style="white-space:nowrap;">${roleLabel[u.role] || u.role}</span>
        </td>
        <td class="px-3 py-2.5 text-xs text-[#6E7B75] min-w-[170px]">${unit ? unit.unit_name : '-'}${sub ? ` (${sub.subdistrict_name})` : ''}</td>
        <td class="px-3 py-2.5 text-center text-xs whitespace-nowrap" style="white-space:nowrap;">
          ${u.is_active
            ? '<span class="inline-flex items-center text-[#3D7A68] font-medium whitespace-nowrap" style="white-space:nowrap;">● ใช้งาน</span>'
            : '<span class="inline-flex items-center text-gray-400 whitespace-nowrap" style="white-space:nowrap;">● ปิด</span>'}
        </td>
        <td class="px-3 py-2.5 text-center whitespace-nowrap" style="white-space:nowrap;">
          <div class="inline-flex items-center justify-center gap-1.5 flex-nowrap" style="white-space:nowrap;">
            <button onclick="resetUserPassword(${u.staff_id}, '${u.username}')" class="px-2.5 py-1 rounded-lg bg-[#FEF7E6] text-[#9E6B1E] border border-[#F3E2BA] text-[11px] font-medium hover:bg-[#F9ECCB] whitespace-nowrap" style="white-space:nowrap;">รีเซ็ตรหัส</button>
            ${(u.role === 'super_admin' || (currentUser && u.staff_id === currentUser.staff_id))
              ? ''
              : `<button onclick="toggleUserActive(${u.staff_id}, ${!u.is_active}, '${u.username}')" class="px-2.5 py-1 rounded-lg bg-white border border-[#EAE4DC] text-[11px] text-[#6E7B75] hover:bg-[#FAF8F5] whitespace-nowrap" style="white-space:nowrap;">${u.is_active ? 'ปิดใช้' : 'เปิดใช้'}</button>`}
            ${(currentUser?.role === 'super_admin' && u.role !== 'super_admin' && u.staff_id !== currentUser.staff_id)
              ? `<button onclick="deleteUserAccount(${u.staff_id})" class="px-2.5 py-1 rounded-lg bg-[#FFF2EE] text-[#B55039] border border-[#FBD8CE] text-[11px] font-medium hover:bg-[#FDE4DC] whitespace-nowrap" style="white-space:nowrap;">ลบ</button>`
              : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

async function resetUserPassword(staffId, username) {
  const { value: newPwd } = await Swal.fire({
    title: `รีเซ็ตรหัสผ่านบัญชี: ${username}`,
    input: 'text',
    inputLabel: 'กำหนดรหัสผ่านชั่วคราวใหม่ (ผู้ใช้จะถูกบังคับให้เปลี่ยนเมื่อล็อกอิน)',
    inputValue: 'lpn2569',
    showCancelButton: true,
    confirmButtonText: 'ยืนยันรีเซ็ต',
    confirmButtonColor: '#3D7A68',
    cancelButtonText: 'ยกเลิก'
  });
  if (!newPwd) return;

  const { data: rpcRes, error } = await db.rpc('rpc_reset_password', {
    p_session_token: getSessionToken(),
    p_target_staff_id: staffId,
    p_new_password: newPwd.trim()
  });
  if (await handleSessionExpiredIfNeeded(rpcRes)) return;
  if (error || !rpcRes || !rpcRes.ok) {
    Swal.fire({ icon: 'error', title: 'ไม่สำเร็จ', text: (rpcRes && rpcRes.message) || (error && error.message) || 'ไม่สามารถรีเซ็ตรหัสผ่านได้' });
    return;
  }
  await writeAuditLog('pwd_reset', 'แอดมินรีเซ็ตรหัสผ่าน', `รีเซ็ตรหัสผ่านให้บัญชี ${username}`);
  Swal.fire({ icon: 'success', title: 'รีเซ็ตรหัสผ่านเรียบร้อย', text: `รหัสชั่วคราวของ ${username} คือ: ${newPwd.trim()}`, confirmButtonColor: '#3D7A68' });
}

async function toggleUserActive(staffId, nextActive, username = '') {
  const actionLabel = nextActive ? 'เปิดใช้งานบัญชี' : 'ปิดใช้งานบัญชี';
  const confirm = await Swal.fire({
    icon: nextActive ? 'question' : 'warning',
    title: `ยืนยัน${actionLabel}${username ? `: ${username}` : ''}?`,
    text: nextActive
      ? 'บัญชีนี้จะกลับมาเข้าสู่ระบบและแสดงในรายงานได้ตามปกติ'
      : 'บัญชีนี้จะไม่สามารถเข้าสู่ระบบได้ และเซสชันที่เปิดค้างอยู่จะถูกยกเลิกทันที',
    showCancelButton: true,
    confirmButtonText: `ยืนยัน${actionLabel}`,
    confirmButtonColor: nextActive ? '#3D7A68' : '#E07A5F',
    cancelButtonText: 'ยกเลิก'
  });
  if (!confirm.isConfirmed) return;

  const { data: rpcRes, error } = await db.rpc('rpc_toggle_user_active', {
    p_session_token: getSessionToken(),
    p_target_staff_id: staffId,
    p_next_active: nextActive
  });
  if (await handleSessionExpiredIfNeeded(rpcRes)) return;
  if (error || !rpcRes || !rpcRes.ok) {
    Swal.fire({
      icon: 'error',
      title: `${actionLabel}ไม่สำเร็จ`,
      text: (rpcRes && rpcRes.message) || (error && error.message) || 'ไม่สามารถเปลี่ยนสถานะบัญชีได้'
    });
    return;
  }

  const targetName = (rpcRes && rpcRes.username) || username || `ID:${staffId}`;
  await writeAuditLog('audit', actionLabel, `${actionLabel} ${targetName} (is_active=${nextActive})`);
  await loadUsersManagement();
  Swal.fire({ icon: 'success', title: `${actionLabel} ${targetName} เรียบร้อยแล้ว`, timer: 1200, showConfirmButton: false });
}

async function deleteUserAccount(staffId) {
  if (!currentUser || currentUser.role !== 'super_admin') {
    Swal.fire({
      icon: 'warning',
      title: 'สงวนสิทธิ์เฉพาะแอดมินจังหวัด',
      text: 'การลบบัญชีผู้ใช้งานสงวนสิทธิ์เฉพาะแอดมินระดับจังหวัดเท่านั้น (แอดมินอำเภอสามารถใช้ปุ่ม "ปิดใช้" หรือ "รีเซ็ตรหัส" ได้)',
      confirmButtonColor: '#3D7A68'
    });
    return;
  }
  const targetUser = manageUsersList.find(u => u.staff_id === staffId);
  const username = targetUser ? (targetUser.username || `ID:${staffId}`) : `ID:${staffId}`;
  const fullName = targetUser ? (targetUser.full_name || username) : username;

  const confirm = await Swal.fire({
    icon: 'warning',
    title: `ยืนยันลบบัญชีผู้ใช้งาน: ${username}?`,
    html: `
      <div class="text-left text-xs space-y-2">
        <p class="p-3 rounded-xl bg-[#FFF2EE] border border-[#FBD8CE] text-[#7A3525]">
          ต้องการลบ <strong>${fullName}</strong> (<code>${username}</code>) ออกจากฐานข้อมูลถาวรหรือไม่?
        </p>
        <p class="text-[#6E7B75]">• หากเป็นบัญชีที่ไม่ได้ใช้งานหรือซ้ำซ้อน ระบบจะลบออกทันที<br>• หากต้องการเก็บประวัติไว้แนะนำให้กดปุ่ม <strong>"ปิดใช้"</strong> แทนการลบถาวร</p>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: 'ยืนยันลบบัญชี',
    confirmButtonColor: '#E07A5F',
    cancelButtonText: 'ยกเลิก'
  });
  if (!confirm.isConfirmed) return;

  Swal.fire({ title: 'กำลังตรวจสอบและลบบัญชี...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  let { data: rpcRes, error } = await db.rpc('rpc_delete_user', {
    p_session_token: getSessionToken(),
    p_target_staff_id: staffId,
    p_force: false
  });
  if (await handleSessionExpiredIfNeeded(rpcRes)) return;

  // หากบัญชีนี้มีประวัติการเรียนบันทึกไว้แล้ว -> ให้เลือกว่าจะปิดใช้แทน หรือยืนยันลบถาวรพร้อมประวัติ (เฉพาะ super_admin)
  if (!error && rpcRes && rpcRes.code === 'HAS_RECORDS') {
    const isSuper = currentUser.role === 'super_admin';
    const choice = await Swal.fire({
      icon: 'warning',
      title: `บัญชีนี้มีประวัติการเรียน ${rpcRes.record_count} รายการ`,
      html: `
        <div class="text-left text-xs space-y-2">
          <p>บัญชี <strong>${fullName}</strong> (<code>${username}</code>) มีประวัติการเรียนบันทึกไว้แล้ว <strong>${rpcRes.record_count} รายการ</strong></p>
          <p class="text-[#6E7B75]">• แนะนำให้เลือก <strong>"ปิดใช้งานแทน"</strong> เพื่อรักษาสถิติย้อนหลัง<br>${isSuper ? '• หรือหากเป็นบัญชีทดสอบ สามารถกด <strong>"ลบถาวรพร้อมประวัติ"</strong> ได้' : ''}</p>
        </div>
      `,
      showCancelButton: true,
      showDenyButton: isSuper,
      confirmButtonText: 'ปิดใช้งานแทน (เก็บประวัติ)',
      confirmButtonColor: '#3D7A68',
      denyButtonText: 'ลบถาวรพร้อมประวัติ',
      denyButtonColor: '#DC2626',
      cancelButtonText: 'ยกเลิก'
    });

    if (choice.isConfirmed) {
      const { data: togRes, error: togErr } = await db.rpc('rpc_toggle_user_active', {
        p_session_token: getSessionToken(),
        p_target_staff_id: staffId,
        p_next_active: false
      });
      if (await handleSessionExpiredIfNeeded(togRes)) return;
      if (togErr || !togRes || !togRes.ok) {
        Swal.fire({ icon: 'error', title: 'ปิดใช้งานไม่สำเร็จ', text: (togRes && togRes.message) || (togErr && togErr.message) });
        return;
      }
      await writeAuditLog('audit', 'ปิดใช้งานบัญชีแทนการลบ', `ปิดใช้งาน ${username} (${fullName}) เพื่อเก็บประวัติ ${rpcRes.record_count} รายการ`);
      await loadUsersManagement();
      Swal.fire({ icon: 'success', title: `ปิดใช้งาน ${username} เรียบร้อยแล้ว`, timer: 1300, showConfirmButton: false });
      return;
    }

    if (choice.isDenied && isSuper) {
      Swal.fire({ title: 'กำลังลบบัญชีและประวัติการเรียน...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
      ({ data: rpcRes, error } = await db.rpc('rpc_delete_user', {
        p_session_token: getSessionToken(),
        p_target_staff_id: staffId,
        p_force: true
      }));
      if (await handleSessionExpiredIfNeeded(rpcRes)) return;
    } else {
      return;
    }
  }

  if (error || !rpcRes || !rpcRes.ok) {
    Swal.fire({
      icon: 'error',
      title: 'ลบบัญชีไม่สำเร็จ',
      text: (rpcRes && rpcRes.message) || (error && error.message) || 'ไม่สามารถลบบัญชีผู้ใช้งานได้'
    });
    return;
  }

  await writeAuditLog('audit', 'ลบบัญชีผู้ใช้งานถาวร', `ลบบัญชี ${username} (${fullName}) ออกจากฐานข้อมูล (ประวัติที่ลบ=${rpcRes.deleted_records || 0})`);
  await loadUsersManagement();
  await loadDashboardData();
  Swal.fire({ icon: 'success', title: `ลบบัญชี ${username} เรียบร้อยแล้ว`, timer: 1400, showConfirmButton: false });
}

function updateAddUserSubdistricts() {
  const uEl = document.getElementById('au-unit');
  const sEl = document.getElementById('au-sub');
  if (!uEl || !sEl) return;
  const uId = parseInt(uEl.value);
  const subs = allSubdistricts.filter(s => s.unit_id === uId && s.subdistrict_type === 'tambon');
  sEl.innerHTML = '<option value="">— ประจำสำนักงาน (ไม่ระบุตำบล) —</option>' +
    subs.map(s => `<option value="${s.subdistrict_id}">${s.subdistrict_name}</option>`).join('');
}

async function openAddUserModal() {
  const isDistAdmin = currentUser && currentUser.role === 'district_admin';
  const unitOpts = allUnits
    .filter(u => currentUser.role === 'super_admin' || u.unit_id === currentUser.unit_id)
    .map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');

  const { value: val } = await Swal.fire({
    title: isDistAdmin ? 'เพิ่มบัญชีผู้ใช้งานใหม่ (ระดับอำเภอ / ศกร.ระดับตำบล / บุคลากรในสังกัด)' : 'เพิ่มบัญชีผู้ใช้งานใหม่',
    width: 560,
    html: `
      <div class="text-left text-xs space-y-2.5">
        <div class="grid grid-cols-2 gap-2">
          <div><label class="block text-gray-600 mb-1">Username *</label><input id="au-user" class="w-full px-3 py-2 border rounded-xl" placeholder="เช่น staff001 หรือ 1251010001"></div>
          <div><label class="block text-gray-600 mb-1">รหัสผ่านเริ่มต้น *</label><input id="au-pwd" class="w-full px-3 py-2 border rounded-xl" value="lpn2569"></div>
        </div>
        <div><label class="block text-gray-600 mb-1">ชื่อ-สกุล *</label><input id="au-name" class="w-full px-3 py-2 border rounded-xl" placeholder="เช่น นายสมชาย ใจดี"></div>
        <div class="grid grid-cols-2 gap-2">
          <div><label class="block text-gray-600 mb-1">ตำแหน่ง</label><input id="au-pos" class="w-full px-3 py-2 border rounded-xl" placeholder="ครู ศกร.ระดับตำบล"></div>
          <div><label class="block text-gray-600 mb-1">ประเภทบุคลากร</label>
            <select id="au-cat" class="w-full px-3 py-2 border rounded-xl">
              <option value="ผู้บริหาร">ผู้บริหาร</option>
              <option value="ข้าราชการครู">ข้าราชการครู</option>
              <option value="บุคลากรทางการศึกษาอื่น">บุคลากรทางการศึกษาอื่น</option>
              <option value="พนักงานราชการ" selected>พนักงานราชการ</option>
              <option value="ลูกจ้างประจำ">ลูกจ้างประจำ</option>
              <option value="ลูกจ้างชั่วคราว/จ้างเหมาบริการ">ลูกจ้างชั่วคราว/จ้างเหมาบริการ</option>
            </select>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <div><label class="block text-gray-600 mb-1">บทบาท (สิทธิ์การดูข้อมูล)</label>
            <select id="au-role" class="w-full px-3 py-2 border rounded-xl">
              <option value="staff">บุคลากร (ล็อกตามสังกัดตำบล/อำเภอ)</option>
              <option value="subdistrict_admin">ผู้ดูแล ศกร.ระดับตำบล (ดูเฉพาะตำบล)</option>
              <option value="district_admin">แอดมินระดับอำเภอ (ดูอำเภอ+ตำบลในสังกัด)</option>
            </select>
          </div>
          <div><label class="block text-gray-600 mb-1">สังกัดหน่วยงาน / อำเภอ *</label><select id="au-unit" onchange="updateAddUserSubdistricts()" ${isDistAdmin ? 'disabled' : ''} class="w-full px-3 py-2 border rounded-xl ${isDistAdmin ? 'bg-gray-100 text-gray-600' : ''}">${unitOpts}</select></div>
        </div>
        <div><label class="block text-gray-600 mb-1">สังกัด ศกร.ระดับตำบล (กรณีประจำตำบล)</label><select id="au-sub" class="w-full px-3 py-2 border rounded-xl"><option value="">— ประจำสำนักงาน (ไม่ระบุตำบล) —</option></select></div>
      </div>
    `,
    didOpen: () => updateAddUserSubdistricts(),
    confirmButtonText: 'สร้างบัญชี',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const username = document.getElementById('au-user').value.trim();
      const pwd = document.getElementById('au-pwd').value.trim();
      const name = document.getElementById('au-name').value.trim();
      const subVal = document.getElementById('au-sub').value;
      const role = document.getElementById('au-role').value;
      if (!username || !pwd || !name) { Swal.showValidationMessage('กรุณากรอกข้อมูลให้ครบ'); return false; }
      if (role === 'subdistrict_admin' && !subVal) {
        Swal.showValidationMessage('บัญชีผู้ดูแล ศกร.ระดับตำบล ต้องระบุสังกัด ศกร.ระดับตำบล ด้วย');
        return false;
      }
      return {
        username,
        password_hash: pwd,
        full_name: name,
        position: document.getElementById('au-pos').value.trim() || 'บุคลากร',
        staff_category: document.getElementById('au-cat').value,
        role,
        unit_id: parseInt(document.getElementById('au-unit').value),
        subdistrict_id: subVal ? parseInt(subVal) : null,
        is_active: true,
        must_change_pwd: true
      };
    }
  });
  if (!val) return;
  const { data: rpcRes, error } = await db.rpc('rpc_upsert_staff_accounts', {
    p_session_token: getSessionToken(),
    p_rows: [val]
  });
  if (await handleSessionExpiredIfNeeded(rpcRes)) return;
  if (error || !rpcRes || !rpcRes.ok) {
    Swal.fire({ icon: 'error', title: 'สร้างบัญชีไม่สำเร็จ', text: (rpcRes && rpcRes.message) || (error && error.message) || 'ไม่สามารถสร้างบัญชีได้' });
    return;
  }
  await writeAuditLog('audit', 'สร้างบัญชีผู้ใช้ใหม่', `สร้างบัญชี ${val.username}`);
  await loadUsersManagement();
  Swal.fire({ icon: 'success', title: 'สร้างบัญชีสำเร็จ!', confirmButtonColor: '#3D7A68' });
}

function downloadStaffImportTemplate() {
  const sampleRows = [
    {
      username: 'lpn001',
      password: 'lpn2569',
      full_name: 'นางสาวตัวอย่าง ใจดี',
      position: 'นักเทคโนโลยีสารสนเทศ',
      staff_category: 'พนักงานราชการ',
      role: 'staff',
      unit_code: 'P51',
      subdistrict_name: ''
    },
    {
      username: 'stf510101',
      password: 'lpn2569',
      full_name: 'นายสมชาย ตัวอย่าง',
      position: 'ครู ศกร.ระดับตำบล',
      staff_category: 'พนักงานราชการ',
      role: 'staff',
      unit_code: '5101',
      subdistrict_name: 'ต้นธง'
    },
    {
      username: 't510102',
      password: 'lpn2569',
      full_name: 'ครูประจำ ศกร.ระดับตำบลในเมือง',
      position: 'ครู ศกร.ระดับตำบล',
      staff_category: 'ข้าราชการครู',
      role: 'subdistrict_admin',
      unit_code: '5101',
      subdistrict_name: 'ในเมือง'
    }
  ];

  const isDistAdmin = currentUser && currentUser.role === 'district_admin';
  const scopedUnits = isDistAdmin ? allUnits.filter(u => u.unit_id === currentUser.unit_id) : allUnits;
  const scopedSubs = allSubdistricts.filter(s => s.subdistrict_type === 'tambon' && (!isDistAdmin || s.unit_id === currentUser.unit_id));
  const refUnits = scopedUnits.map(u => ({
    'unit_code (ใส่ในชีตนำเข้า)': u.unit_code,
    'ชื่อหน่วยงาน / สกร.ระดับอำเภอ': u.unit_name,
    'ประเภท': u.unit_type
  }));
  const refSubs = scopedSubs.map(s => {
    const u = allUnits.find(x => x.unit_id === s.unit_id);
    return {
      'unit_code': u ? u.unit_code : '',
      'สกร.ระดับอำเภอ': u ? u.unit_name : '',
      'subdistrict_name (คัดลอกชื่อไปใส่ได้เลย)': s.subdistrict_name
    };
  });

  const wb = XLSX.utils.book_new();
  const wsMain = XLSX.utils.json_to_sheet(sampleRows);
  wsMain['!cols'] = [{ wch: 16 }, { wch: 12 }, { wch: 28 }, { wch: 24 }, { wch: 26 }, { wch: 18 }, { wch: 12 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(wb, wsMain, 'นำเข้าบัญชี_138คน');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(refUnits), 'รหัสหน่วยงาน_9แห่ง');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(refSubs), 'รายชื่อศกร_ระดับตำบล');
  XLSX.writeFile(wb, 'เทมเพลตนำเข้าบัญชีบุคลากร_138คน_ลำพูน.xlsx');
}

async function openBulkImportUsersModal() {
  if (!currentUser || !['super_admin', 'district_admin'].includes(currentUser.role)) return;

  const { value: file } = await Swal.fire({
    title: 'นำเข้าบัญชีบุคลากรจากไฟล์ Excel (รองรับครบ 138 คน)',
    width: 600,
    html: `
      <div class="text-left text-xs space-y-3">
        <div class="p-3 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C] space-y-1">
          <p class="font-semibold">คอลัมน์ที่รองรับในไฟล์ Excel (.xlsx / .csv):</p>
          <p><code>username</code>, <code>password</code>, <code>full_name</code>, <code>position</code>, <code>staff_category</code>, <code>role</code> (<code>staff</code> / <code>subdistrict_admin</code> / <code>district_admin</code>), <code>unit_code</code> (เช่น P51, 5101–5108), <code>subdistrict_name</code> (ชื่อตำบล หรือว่างถ้าอยู่สำนักงาน)</p>
        </div>
        <div>
          <label class="block font-medium text-gray-700 mb-1">เลือกไฟล์ Excel รายชื่อบุคลากร *</label>
          <input id="bulk-users-file" type="file" accept=".xlsx,.xls,.csv" class="w-full text-xs border border-[#EAE4DC] rounded-xl p-2 bg-[#FAF8F5]">
        </div>
        <p class="text-[11px] text-[#6E7B75]">• หาก <code>username</code> ซ้ำกับที่มีอยู่ ระบบจะอัปเดตข้อมูลสังกัด/ชื่อให้ตรงกัน (Upsert)<br>• ระบบจะตั้งค่าบังคับให้ผู้ใช้เปลี่ยนรหัสผ่านเมื่อเข้าสู่ระบบครั้งแรกเพื่อความปลอดภัย (PDPA)</p>
      </div>
    `,
    confirmButtonText: 'อ่านไฟล์และตรวจสอบข้อมูล',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const inp = document.getElementById('bulk-users-file');
      if (!inp || !inp.files || !inp.files.length) {
        Swal.showValidationMessage('กรุณาเลือกไฟล์ Excel ก่อนดำเนินการ');
        return false;
      }
      return inp.files[0];
    }
  });
  if (!file) return;

  Swal.fire({ title: 'กำลังอ่านและตรวจสอบไฟล์ Excel...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  try {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const preferredSheetName = wb.SheetNames.find(n => /บุคลากร|นำเข้า/i.test(n)) || wb.SheetNames[0];
    const firstSheet = wb.Sheets[preferredSheetName];
    const rawRows = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });

    if (!rawRows.length) {
      Swal.fire('ไม่พบข้อมูลในไฟล์', 'ชีตแรกของไฟล์ Excel ไม่มีแถวข้อมูล', 'warning');
      return;
    }

    const pick = (row, keys) => {
      for (const k of keys) {
        if (row[k] !== undefined && String(row[k]).trim() !== '') return String(row[k]).trim();
      }
      return '';
    };
    const normSub = (s) => String(s || '').replace(/^(ศกร\.ระดับตำบล|ศกร\.ตำบล|กศน\.ตำบล|ตำบล|ต\.)\s*/g, '').trim();

    const validPayloads = [];
    const warnings = [];

    rawRows.forEach((row, idx) => {
      const rowNo = idx + 2;
      const username = pick(row, ['username', 'Username', 'ชื่อผู้ใช้', 'ชื่อผู้ใช้งาน']);
      const password = pick(row, ['password', 'Password', 'รหัสผ่าน']) || 'lpn2569';
      const fullName = pick(row, ['full_name', 'ชื่อ-สกุล', 'ชื่อสกุล', 'ชื่อ']);
      const position = pick(row, ['position', 'ตำแหน่ง']) || 'บุคลากร';
      const staffCategory = pick(row, ['staff_category', 'ประเภทบุคลากร']) || 'พนักงานราชการ';
      let role = pick(row, ['role', 'บทบาท', 'สิทธิ์']) || 'staff';
      if (!['staff', 'subdistrict_admin', 'district_admin'].includes(role)) role = 'staff';
      // แอดมินอำเภอสามารถนำเข้าได้ทั้ง district_admin, subdistrict_admin และ staff เฉพาะในอำเภอของตนเอง (ห้าม super_admin)

      const unitRaw = pick(row, ['unit_code', 'รหัสหน่วยงาน', 'หน่วยงาน', 'อำเภอ', 'สกร.ระดับอำเภอ']);
      const subRaw = pick(row, ['subdistrict_name', 'ศกร.ระดับตำบล', 'ตำบล']);

      if (!username || !fullName) {
        warnings.push(`แถวที่ ${rowNo}: ข้าม (ไม่มี username หรือชื่อ-สกุล)`);
        return;
      }

      let unitObj = allUnits.find(u =>
        String(u.unit_code).toLowerCase() === unitRaw.toLowerCase() ||
        u.unit_name.includes(unitRaw)
      );
      if (!unitObj && currentUser.role === 'district_admin') {
        unitObj = allUnits.find(u => u.unit_id === currentUser.unit_id);
      }
      if (!unitObj) {
        warnings.push(`แถวที่ ${rowNo} (${username}): ไม่พบหน่วยงาน "${unitRaw}"`);
        return;
      }
      if (currentUser.role === 'district_admin' && unitObj.unit_id !== currentUser.unit_id) {
        warnings.push(`แถวที่ ${rowNo} (${username}): อยู่นอกเขตอำเภอของคุณ (ข้าม)`);
        return;
      }

      let subId = null;
      if (subRaw) {
        const cleanSub = normSub(subRaw);
        const subObj = allSubdistricts.find(s =>
          s.unit_id === unitObj.unit_id &&
          (normSub(s.subdistrict_name) === cleanSub || s.subdistrict_name.includes(cleanSub))
        );
        if (subObj) subId = subObj.subdistrict_id;
        else warnings.push(`แถวที่ ${rowNo} (${username}): ไม่พบตำบล "${subRaw}" ใน ${unitObj.unit_name} (บันทึกเป็นไม่ระบุตำบล)`);
      }

      validPayloads.push({
        username,
        password_hash: password,
        full_name: fullName,
        position,
        staff_category: staffCategory,
        role,
        unit_id: unitObj.unit_id,
        subdistrict_id: subId,
        is_active: true,
        must_change_pwd: true
      });
    });

    if (!validPayloads.length) {
      Swal.fire({
        icon: 'error',
        title: 'ไม่มีรายการที่พร้อมนำเข้า',
        html: `<div class="text-left text-xs max-h-48 overflow-y-auto">${warnings.join('<br>')}</div>`
      });
      return;
    }

    const confirm = await Swal.fire({
      icon: 'question',
      title: `ยืนยันนำเข้าบัญชีผู้ใช้งาน ${validPayloads.length} บัญชี?`,
      html: `
        <div class="text-left text-xs space-y-2">
          <p class="p-2.5 rounded-xl bg-[#EEFAF5] text-[#1B4E3C] font-semibold">พร้อมนำเข้า/อัปเดต: ${validPayloads.length} บัญชี</p>
          ${warnings.length ? `<div class="p-2.5 rounded-xl bg-[#FFF9EB] border border-[#FAE5B4] text-[#855A18] max-h-36 overflow-y-auto"><strong>ข้อสังเกต (${warnings.length} รายการ):</strong><br>${warnings.slice(0, 15).join('<br>')}</div>` : ''}
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: `ยืนยันนำเข้า ${validPayloads.length} บัญชี`,
      confirmButtonColor: '#3D7A68',
      cancelButtonText: 'ยกเลิก'
    });
    if (!confirm.isConfirmed) return;

    Swal.fire({ title: `กำลังบันทึก ${validPayloads.length} บัญชี...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    const { data: rpcRes, error } = await db.rpc('rpc_upsert_staff_accounts', {
      p_session_token: getSessionToken(),
      p_rows: validPayloads
    });
    if (error) throw error;
    if (await handleSessionExpiredIfNeeded(rpcRes)) return;
    if (!rpcRes || !rpcRes.ok) throw new Error((rpcRes && rpcRes.message) || 'นำเข้าบัญชีไม่สำเร็จ');

    await writeAuditLog('audit', 'นำเข้าบัญชีบุคลากรแบบกลุ่ม (Excel)', `นำเข้าสำเร็จ ${validPayloads.length} บัญชี`);
    await loadUsersManagement();

    Swal.fire({
      icon: 'success',
      title: `นำเข้าบัญชีผู้ใช้งานสำเร็จ ${validPayloads.length} บัญชี!`,
      text: 'บุคลากรสามารถเข้าสู่ระบบด้วย Username/Password เพื่อดูแดชบอร์ดเฉพาะตำบล/อำเภอของตนเองและรายงานผลได้ทันที',
      confirmButtonColor: '#3D7A68'
    });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'นำเข้าไม่สำเร็จ', text: err.message });
  }
}

function exportUsersListExcel() {
  if (!manageUsersList.length) {
    Swal.fire('ไม่พบข้อมูล', 'ยังไม่มีรายชื่อบัญชีผู้ใช้สำหรับส่งออก', 'info');
    return;
  }
  const roleLabel = { super_admin: 'แอดมินจังหวัด', district_admin: 'แอดมินอำเภอ', subdistrict_admin: 'ผู้ดูแล ศกร.ระดับตำบล', staff: 'บุคลากร' };
  const rows = manageUsersList.map((u, i) => {
    const unit = allUnits.find(x => x.unit_id === u.unit_id);
    const sub = allSubdistricts.find(x => x.subdistrict_id === u.subdistrict_id);
    return {
      'ลำดับ': i + 1,
      'Username': u.username,
      'ชื่อ-สกุล': u.full_name,
      'ตำแหน่ง': u.position || '-',
      'ประเภทบุคลากร': u.staff_category || '-',
      'บทบาท': roleLabel[u.role] || u.role,
      'หน่วยงาน / สกร.ระดับอำเภอ': unit ? unit.unit_name : '-',
      'ศกร.ระดับตำบล': sub ? sub.subdistrict_name : '-',
      'สถานะ': u.is_active ? 'ใช้งาน' : 'ปิดใช้งาน'
    };
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'รายชื่อบัญชีผู้ใช้');
  XLSX.writeFile(wb, `รายชื่อบัญชีผู้ใช้_AiPass_ลำพูน.xlsx`);
}

function buildDistrictAccountsWorksheet(unitObj, usersInUnit, includeStaff = true, defaultPwd = 'lpn2569') {
  const roleRank = { district_admin: 1, subdistrict_admin: 2, staff: 3, super_admin: 0 };
  const roleLabel = { super_admin: 'แอดมินจังหวัด', district_admin: 'แอดมินอำเภอ', subdistrict_admin: 'ผู้ดูแล ศกร.ระดับตำบล', staff: 'บุคลากร' };
  const loginUrl = window.location.origin + window.location.pathname;

  const filtered = (usersInUnit || [])
    .filter(u => u.is_active !== false && u.role !== 'super_admin' && (includeStaff || u.role !== 'staff'))
    .sort((a, b) => (roleRank[a.role] ?? 9) - (roleRank[b.role] ?? 9) || String(a.username || '').localeCompare(String(b.username || '')));

  const aoa = [
    [`ใบแจ้งบัญชีผู้ใช้งานระบบ AiPass Lamphun — ${unitObj.unit_name}`],
    [`ลิงก์เข้าสู่ระบบ: ${loginUrl}   |   รหัสผ่านเริ่มต้น: ${defaultPwd} (ระบบจะให้เปลี่ยนรหัสใหม่เมื่อเข้าสู่ระบบครั้งแรก)`],
    [],
    ['ลำดับ', 'บทบาท (Role)', 'Username', 'Password เริ่มต้น', 'ชื่อ-สกุล / ชื่อบัญชี', 'ตำแหน่ง', 'ศกร.ระดับตำบล', 'สถานะรหัสผ่าน']
  ];

  filtered.forEach((u, idx) => {
    const sub = allSubdistricts.find(s => s.subdistrict_id === u.subdistrict_id);
    aoa.push([
      idx + 1,
      roleLabel[u.role] || u.role,
      u.username || '',
      u.must_change_pwd === false ? '(เปลี่ยนรหัสแล้ว — รีเซ็ตได้)' : defaultPwd,
      u.full_name || '',
      u.position || '-',
      sub ? sub.subdistrict_name : (u.role === 'district_admin' ? 'ระดับอำเภอ' : 'ประจำสำนักงาน'),
      u.must_change_pwd === false ? 'ตั้งรหัสส่วนตัวแล้ว' : 'ยังไม่เปลี่ยนรหัสครั้งแรก'
    ]);
  });

  if (!filtered.length) {
    aoa.push(['-', 'ยังไม่มีบัญชีผู้ใช้งานที่เปิดใช้งานในอำเภอนี้', '', '', '', '', '', '']);
  }

  aoa.push([]);
  aoa.push(['คำแนะนำ:', '1) เข้าเว็บไซต์ด้านบนและกดปุ่ม "เข้าสู่ระบบ" มุมซ้ายล่าง  2) กรอก Username และ Password เริ่มต้น  3) ตั้งรหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร) ตามมาตรฐาน PDPA']);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 7 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 7 } }
  ];
  ws['!cols'] = [{ wch: 7 }, { wch: 24 }, { wch: 18 }, { wch: 24 }, { wch: 30 }, { wch: 22 }, { wch: 22 }, { wch: 24 }];
  return { ws, count: filtered.length };
}

async function openExportDistrictAccountsModal() {
  if (!manageUsersList.length) {
    Swal.fire('ไม่พบข้อมูล', 'ยังไม่มีรายชื่อบัญชีผู้ใช้สำหรับส่งออก', 'info');
    return;
  }
  const distUnits = allUnits.filter(u =>
    u.unit_type === 'district' &&
    (currentUser?.role === 'super_admin' || u.unit_id === currentUser?.unit_id)
  );
  const unitOpts = (currentUser?.role === 'super_admin' ? '<option value="ALL_8">📦 ส่งออกรวม 1 ไฟล์ (แยก 8 ชีตตามอำเภอ + หน้าสรุป)</option>' : '') +
    distUnits.map(u => `<option value="${u.unit_id}">📄 เฉพาะ ${u.unit_name} (ไฟล์เดี่ยวสำหรับส่งให้อำเภอ)</option>`).join('');

  const { value: cfg } = await Swal.fire({
    title: 'ส่งออกไฟล์ Username & Password แจกอำเภอ',
    width: 560,
    html: `
      <div class="text-left text-xs space-y-3">
        <p class="p-3 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C]">
          ดึงรายชื่อ <strong>Username จริงล่าสุดจากฐานข้อมูล</strong> (เฉพาะบัญชีที่เปิดใช้งาน) แยกตามอำเภอพร้อมรหัสผ่านเริ่มต้นและลิงก์เข้าใช้งาน
        </p>
        <div>
          <label class="block font-medium text-gray-600 mb-1">รูปแบบไฟล์ที่ต้องการส่งออก</label>
          <select id="exp-dist-mode" class="w-full px-3 py-2 border rounded-xl bg-white">${unitOpts}</select>
        </div>
        <div>
          <label class="block font-medium text-gray-600 mb-1">รหัสผ่านเริ่มต้นที่ระบุในใบแจ้ง</label>
          <input id="exp-dist-pwd" class="w-full px-3 py-2 border rounded-xl font-mono" value="lpn2569">
        </div>
        <label class="flex items-center gap-2 cursor-pointer">
          <input id="exp-dist-include-staff" type="checkbox" checked class="rounded accent-[#3D7A68]">
          <span>รวมบัญชีบุคลากรรายบุคคล (staff) ในอำเภอนั้นด้วย <em>(หากไม่ติ๊ก จะออกเฉพาะบัญชีแอดมินอำเภอ + ศกร.ระดับตำบล)</em></span>
        </label>
      </div>
    `,
    confirmButtonText: 'ดาวน์โหลดไฟล์ Excel',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => ({
      mode: document.getElementById('exp-dist-mode').value,
      defaultPwd: document.getElementById('exp-dist-pwd').value.trim() || 'lpn2569',
      includeStaff: !!document.getElementById('exp-dist-include-staff')?.checked
    })
  });
  if (!cfg) return;

  const wb = XLSX.utils.book_new();
  if (cfg.mode === 'ALL_8') {
    const summaryRows = [];
    distUnits.forEach((u, idx) => {
      const uUsers = manageUsersList.filter(x => x.unit_id === u.unit_id && x.is_active !== false);
      const { ws, count } = buildDistrictAccountsWorksheet(u, uUsers, cfg.includeStaff, cfg.defaultPwd);
      const sheetTitle = `${String(idx + 1).padStart(2, '0')}_${u.unit_name.replace('สกร.ระดับอำเภอ', 'อ.')}`.slice(0, 31);
      XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
      summaryRows.push({
        'ลำดับ': idx + 1,
        'รหัสอำเภอ': u.unit_code,
        'สกร.ระดับอำเภอ': u.unit_name,
        'แอดมินอำเภอ (บัญชี)': uUsers.filter(x => x.role === 'district_admin').length,
        'ผู้ดูแล ศกร.ระดับตำบล (บัญชี)': uUsers.filter(x => x.role === 'subdistrict_admin').length,
        'บุคลากร (บัญชี)': uUsers.filter(x => x.role === 'staff').length,
        'รวมในชีตแจก (บัญชี)': count,
        'ชื่อชีต': sheetTitle
      });
    });
    const wsSum = XLSX.utils.json_to_sheet(summaryRows);
    wsSum['!cols'] = [{ wch: 7 }, { wch: 11 }, { wch: 28 }, { wch: 18 }, { wch: 24 }, { wch: 16 }, { wch: 18 }, { wch: 22 }];
    // ย้ายชีตสรุปไว้หน้าแรก
    XLSX.utils.book_append_sheet(wb, wsSum, 'สรุปภาพรวม_8อำเภอ');
    const sumName = wb.SheetNames.pop();
    wb.SheetNames.unshift(sumName);
    XLSX.writeFile(wb, `ชุดบัญชี_Username_Password_แจก8อำเภอ_ลำพูน_ข้อมูลจริง.xlsx`);
  } else {
    const u = distUnits.find(x => String(x.unit_id) === String(cfg.mode));
    if (!u) return;
    const uUsers = manageUsersList.filter(x => x.unit_id === u.unit_id && x.is_active !== false);
    const { ws } = buildDistrictAccountsWorksheet(u, uUsers, cfg.includeStaff, cfg.defaultPwd);
    XLSX.utils.book_append_sheet(wb, ws, u.unit_name.replace('สกร.ระดับอำเภอ', 'อ.').slice(0, 31));
    XLSX.writeFile(wb, `บัญชีผู้ใช้_AiPass_${u.unit_name.replace(/\s+/g, '_')}.xlsx`);
  }
}

// ======================== GRADUATES TABLE & EXCEL EXPORT ========================
async function loadGraduatesTable() {
  const scope = getActiveDashboardScope();
  if (scope.level === 'province') {
    const { data } = await db.from('v_export_course_graduates').select('*');
    graduatesData = data || [];
    renderGraduatesTable(graduatesData);
    return;
  }

  // คำนวณยอดผู้จบหลักสูตรเฉพาะอำเภอหรือเฉพาะ ศกร.ระดับตำบล ตามสิทธิ์/พื้นที่ที่เลือก
  const { data: recs } = await fetchAllRows(() => {
    let q = db.from('learning_records')
      .select('course_id, learner_type')
      .eq('term_id', activeTermId)
      .eq('record_mode', 'course_completed');
    if (scope.unitId) q = q.eq('unit_id', parseInt(scope.unitId));
    if (scope.subdistrictId) q = q.eq('subdistrict_id', parseInt(scope.subdistrictId));
    return q;
  });
  const agg = {};
  (recs || []).forEach(r => {
    if (!r.course_id) return;
    if (!agg[r.course_id]) agg[r.course_id] = { staff: 0, pri: 0, jun: 0, sen: 0, voc: 0, pub: 0 };
    if (r.learner_type === 'staff') agg[r.course_id].staff++;
    else if (r.learner_type === 'student_primary') agg[r.course_id].pri++;
    else if (r.learner_type === 'student_junior') agg[r.course_id].jun++;
    else if (r.learner_type === 'student_senior') agg[r.course_id].sen++;
    else if (r.learner_type === 'student_vocational') agg[r.course_id].voc++;
    else if (r.learner_type === 'public') agg[r.course_id].pub++;
  });

  graduatesData = allCourses.filter(c => c.is_reportable).map(c => {
    const a = agg[c.course_id] || { staff: 0, pri: 0, jun: 0, sen: 0, voc: 0, pub: 0 };
    const total = a.staff + a.pri + a.jun + a.sen + a.voc + a.pub;
    return {
      'รหัสหลักสูตร': c.export_course_code || c.course_order,
      'หลักสูตร': c.course_name,
      'ประเภท': c.course_type,
      'บุคลากร': a.staff,
      'ประถม': a.pri,
      'ม.ต้น': a.jun,
      'ม.ปลาย': a.sen,
      'ปวช.': a.voc,
      'ประชาชนทั่วไป': a.pub,
      'รวม': total,
      'ชั่วโมงเรียนรู้': Number((total * Number(c.learning_hours || 0)).toFixed(2))
    };
  });
  renderGraduatesTable(graduatesData);
}

function renderGraduatesTable(rows) {
  const tbody = document.getElementById('graduatesTableBody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center py-8 text-[#6E7B75]">ไม่พบข้อมูลหลักสูตร</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr class="hover:bg-[#FAF8F5] transition">
      <td class="px-3 py-2.5 text-center text-[#6E7B75]">${r['รหัสหลักสูตร'] || '-'}</td>
      <td class="px-3 py-2.5 font-medium text-[#2F3633]">${r['หลักสูตร']}</td>
      <td class="px-3 py-2.5 text-center">${r['บุคลากร']}</td>
      <td class="px-3 py-2.5 text-center">${r['ประถม']}</td>
      <td class="px-3 py-2.5 text-center">${r['ม.ต้น']}</td>
      <td class="px-3 py-2.5 text-center">${r['ม.ปลาย']}</td>
      <td class="px-3 py-2.5 text-center text-[#644891] font-medium">${r['ปวช.']}</td>
      <td class="px-3 py-2.5 text-center">${r['ประชาชนทั่วไป']}</td>
      <td class="px-3 py-2.5 text-center font-bold text-[#2C5C4E]">${r['รวม']}</td>
    </tr>
  `).join('');
}

function filterGraduatesTable() {
  const kw = document.getElementById('searchGraduatesInput').value.toLowerCase().trim();
  renderGraduatesTable(graduatesData.filter(r => (r['หลักสูตร'] || '').toLowerCase().includes(kw)));
}

function exportExcelCentralForm(includeVocational = false) {
  if (!graduatesData.length) {
    Swal.fire('ไม่พบข้อมูล', 'กรุณารอโหลดข้อมูลตารางสักครู่', 'warning');
    return;
  }
  const exportRows = graduatesData.map(r => {
    const base = {
      'รหัสหลักสูตร': r['รหัสหลักสูตร'],
      'หลักสูตร': r['หลักสูตร'],
      'ประเภท': r['ประเภท'],
      'บุคลากร': r['บุคลากร'],
      'ประถม': r['ประถม'],
      'ม.ต้น': r['ม.ต้น'],
      'ม.ปลาย': r['ม.ปลาย']
    };
    if (includeVocational) base['ปวช.'] = r['ปวช.'];
    base['ประชาชนทั่วไป'] = r['ประชาชนทั่วไป'];
    if (includeVocational) {
      base['รวม'] = r['รวม'];
      base['ชั่วโมงเรียนรู้'] = r['ชั่วโมงเรียนรู้'];
    }
    return base;
  });

  const ws = XLSX.utils.json_to_sheet(exportRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'ผู้จบหลักสูตร');
  const fname = includeVocational
    ? `ผู้จบหลักสูตร_จังหวัดลำพูน_ครบปวช_${activeTermCode.replace('/', '-')}.xlsx`
    : 'แบบฟอร์มผู้จบหลักสูตร_จังหวัดลำพูน.xlsx';
  XLSX.writeFile(wb, fname);
}

// ======================== TOP-DOWN QUOTA ALLOCATION & TERMS ========================
function switchQuotaTab(tab) {
  document.getElementById('quota-panel-province').classList.toggle('hidden', tab !== 'province');
  document.getElementById('quota-panel-district').classList.toggle('hidden', tab !== 'district');
  document.getElementById('qtab-province').classList.toggle('active', tab === 'province');
  document.getElementById('qtab-district').classList.toggle('active', tab === 'district');
  if (tab === 'district') loadSubdistrictQuotaEditor();
}

async function openAddTermModal() {
  if (!currentUser || currentUser.role !== 'super_admin') {
    Swal.fire({ icon: 'warning', title: 'เฉพาะแอดมินจังหวัด', text: 'กรุณาเข้าสู่ระบบด้วยบัญชีแอดมินจังหวัดเพื่อจัดการภาคเรียน', confirmButtonColor: '#3D7A68' });
    return;
  }

  // โหลดรายการภาคเรียนล่าสุดจากฐานข้อมูลทุกครั้งก่อนเปิดหน้าต่าง
  const { data: latestTerms } = await db.from('academic_terms').select('*').order('term_id', { ascending: false });
  if (latestTerms && latestTerms.length) {
    allTerms = latestTerms;
    renderGlobalTermSelect();
  }

  const listHtml = allTerms.length
    ? allTerms.map(t => {
        const safeCode = String(t.term_code || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        const safeName = String(t.term_name || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        const activeBadge = t.is_active
          ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EEFAF5] text-[#1B4E3C] border border-[#BFE8D6]">★ ภาคเรียนปัจจุบัน</span>'
          : '<span class="px-2 py-0.5 rounded-full text-[10px] bg-gray-100 text-gray-500">ย้อนหลัง / ไม่ใช้งานหลัก</span>';
        const setActiveBtn = t.is_active
          ? ''
          : `<button type="button" onclick="setTermAsActive(${t.term_id}, '${safeCode}')" class="px-2.5 py-1 rounded-lg bg-[#EEFAF5] border border-[#C6ECDC] text-[#277358] text-[11px] font-medium hover:bg-[#DCF3E9]">ตั้งเป็นปัจจุบัน</button>`;
        const deleteBtn = t.is_active
          ? ''
          : `<button type="button" onclick="deleteTermIfEmpty(${t.term_id}, '${safeCode}', '${safeName}')" class="px-2.5 py-1 rounded-lg bg-[#FFF2EE] border border-[#FBD8CE] text-[#B55039] text-[11px] font-medium hover:bg-[#FDE4DC]">ลบ</button>`;

        return `
          <div class="p-3 rounded-2xl border ${t.is_active ? 'border-[#86CBB0] bg-[#F5FCF9]' : 'border-[#EAE4DC] bg-white'} flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-bold text-[#2C5C4E] text-sm">${t.term_code}</span>
                ${activeBadge}
              </div>
              <p class="text-xs text-[#4A5550] mt-0.5 truncate">${t.term_name}</p>
            </div>
            <div class="flex flex-wrap items-center gap-1.5 shrink-0">
              ${setActiveBtn}
              <button type="button" onclick="openEditTermModal(${t.term_id})" class="px-2.5 py-1 rounded-lg bg-[#FFF9EB] border border-[#FAE5B4] text-[#9E6B1E] text-[11px] font-medium hover:bg-[#FCECC4]">แก้ไข</button>
              ${deleteBtn}
            </div>
          </div>
        `;
      }).join('')
    : '<p class="text-center py-4 text-xs text-gray-500">ยังไม่มีข้อมูลภาคเรียนในระบบ</p>';

  await Swal.fire({
    title: 'จัดการภาคเรียนครบวงจร',
    width: 680,
    html: `
      <div class="text-left space-y-4 text-xs">
        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <p class="font-bold text-[#2C5C4E] text-xs">รายการภาคเรียนทั้งหมดในระบบ (${allTerms.length} ภาคเรียน)</p>
            <span class="text-[10px] text-[#6E7B75]">ลบได้เฉพาะภาคเรียนที่ไม่ใช่ปัจจุบันและยังไม่มีข้อมูลผูกอยู่</span>
          </div>
          <div class="space-y-2 max-h-60 overflow-y-auto pr-1">${listHtml}</div>
        </div>

        <div class="p-4 rounded-2xl bg-[#FAF8F5] border border-[#EAE4DC] space-y-3">
          <p class="font-bold text-[#2C5C4E] text-xs flex items-center gap-1.5">➕ เพิ่มภาคเรียนใหม่</p>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label class="block text-[11px] font-medium text-gray-600 mb-1">รหัสภาคเรียน *</label>
              <input id="swal-term-code" class="w-full px-3 py-2 border border-[#EAE4DC] bg-white rounded-xl text-xs" placeholder="เช่น 1/2570">
            </div>
            <div class="sm:col-span-2">
              <label class="block text-[11px] font-medium text-gray-600 mb-1">ชื่อภาคเรียน *</label>
              <input id="swal-term-name" class="w-full px-3 py-2 border border-[#EAE4DC] bg-white rounded-xl text-xs" placeholder="เช่น ภาคเรียนที่ 1 ปีการศึกษา 2570">
            </div>
          </div>
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <label class="inline-flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
              <input type="checkbox" id="swal-term-active" checked class="rounded accent-[#3D7A68]">
              <span>ตั้งเป็นภาคเรียนปัจจุบันทันทีหลังบันทึก</span>
            </label>
            <button type="button" onclick="createNewTermFromManager()" class="px-4 py-2 rounded-xl bg-[#3D7A68] text-white text-xs font-semibold hover:bg-[#2C5C4E] transition shadow-xs">
              + บันทึกเพิ่มภาคเรียนใหม่
            </button>
          </div>
        </div>
      </div>
    `,
    showConfirmButton: false,
    showCloseButton: true,
    showCancelButton: true,
    cancelButtonText: 'ปิดหน้าต่าง'
  });
}

function openManageTermsModal() {
  return openAddTermModal();
}

async function createNewTermFromManager() {
  const code = (document.getElementById('swal-term-code')?.value || '').trim();
  const name = (document.getElementById('swal-term-name')?.value || '').trim();
  const setActive = !!document.getElementById('swal-term-active')?.checked;

  if (!code || !name) {
    Swal.showValidationMessage('กรุณากรอกรหัสภาคเรียนและชื่อภาคเรียนให้ครบถ้วน');
    return;
  }
  if (allTerms.some(t => String(t.term_code).trim().toLowerCase() === code.toLowerCase())) {
    Swal.showValidationMessage(`รหัสภาคเรียน "${code}" มีอยู่ในระบบแล้ว กรุณาใช้รหัสอื่นหรือกดแก้ไขจากรายการด้านบน`);
    return;
  }

  Swal.fire({ title: 'กำลังเพิ่มภาคเรียนใหม่...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    if (setActive) {
      await db.from('academic_terms').update({ is_active: false }).neq('term_id', 0);
    }
    const { error } = await db.from('academic_terms').insert([{
      term_code: code,
      term_name: name,
      is_active: setActive
    }]);
    if (error) throw error;

    await writeAuditLog('audit', 'เพิ่มภาคเรียนใหม่', `เพิ่มภาคเรียน ${code} (${name}) active=${setActive}`);
    await loadMasterData();
    await loadQuotaManagement();
    await loadDashboardData();

    await Swal.fire({
      icon: 'success',
      title: `เพิ่มภาคเรียน ${code} เรียบร้อยแล้ว`,
      text: setActive ? 'ระบบสลับเป็นภาคเรียนปัจจุบันให้อัตโนมัติแล้ว' : 'สามารถเลือกดูภาคเรียนนี้ได้จากแถบด้านซ้าย',
      timer: 1600,
      showConfirmButton: false
    });
    openAddTermModal();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'ไม่สามารถเพิ่มภาคเรียนได้', text: err.message });
  }
}

async function setTermAsActive(termId, termCode) {
  const confirm = await Swal.fire({
    icon: 'question',
    title: `ตั้งภาคเรียน ${termCode} เป็นภาคเรียนปัจจุบัน?`,
    text: 'ทุกหน้าจอและแบบฟอร์มส่งรายงานจะเปลี่ยนค่าเริ่มต้นเป็นภาคเรียนนี้ (ข้อมูลภาคเรียนเดิมยังดูย้อนหลังได้)',
    showCancelButton: true,
    confirmButtonText: 'ยืนยันสลับภาคเรียนปัจจุบัน',
    confirmButtonColor: '#3D7A68',
    cancelButtonText: 'ยกเลิก'
  });
  if (!confirm.isConfirmed) { openAddTermModal(); return; }

  Swal.fire({ title: 'กำลังสลับภาคเรียนปัจจุบัน...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    await db.from('academic_terms').update({ is_active: false }).neq('term_id', 0);
    const { error } = await db.from('academic_terms').update({ is_active: true }).eq('term_id', termId);
    if (error) throw error;

    await writeAuditLog('audit', 'สลับภาคเรียนปัจจุบัน', `ตั้งภาคเรียน ${termCode} (term_id=${termId}) เป็นภาคเรียนปัจจุบัน`);
    await loadMasterData();
    await loadQuotaManagement();
    await loadDashboardData();

    await Swal.fire({ icon: 'success', title: `สลับเป็นภาคเรียน ${termCode} แล้ว`, timer: 1300, showConfirmButton: false });
    openAddTermModal();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'สลับภาคเรียนไม่สำเร็จ', text: err.message });
  }
}

async function openEditTermModal(termId) {
  const term = allTerms.find(t => t.term_id === termId);
  if (!term) return;

  const { value: edited } = await Swal.fire({
    title: `แก้ไขข้อมูลภาคเรียน (${term.term_code})`,
    html: `
      <div class="text-left space-y-3 text-xs">
        <div>
          <label class="block font-medium text-gray-600 mb-1">รหัสภาคเรียน *</label>
          <input id="edit-term-code" class="w-full px-3 py-2 border rounded-xl text-sm" value="${String(term.term_code || '').replace(/"/g, '&quot;')}">
        </div>
        <div>
          <label class="block font-medium text-gray-600 mb-1">ชื่อภาคเรียน *</label>
          <input id="edit-term-name" class="w-full px-3 py-2 border rounded-xl text-sm" value="${String(term.term_name || '').replace(/"/g, '&quot;')}">
        </div>
        <p class="text-[11px] text-[#6E7B75] bg-[#FAF8F5] p-2.5 rounded-xl border border-[#EAE4DC]">หากมีการเปลี่ยนรหัสภาคเรียน ระบบจะอัปเดตรหัสภาคเรียนของข้อมูลนักศึกษาที่ผูกกับภาคเรียนเดิมให้ตรงกันอัตโนมัติ</p>
      </div>
    `,
    confirmButtonText: 'บันทึกการแก้ไข',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'กลับ',
    preConfirm: () => {
      const code = document.getElementById('edit-term-code').value.trim();
      const name = document.getElementById('edit-term-name').value.trim();
      if (!code || !name) {
        Swal.showValidationMessage('กรุณากรอกรหัสภาคเรียนและชื่อภาคเรียนให้ครบถ้วน');
        return false;
      }
      const dup = allTerms.some(t => t.term_id !== termId && String(t.term_code).trim().toLowerCase() === code.toLowerCase());
      if (dup) {
        Swal.showValidationMessage(`รหัสภาคเรียน "${code}" ซ้ำกับภาคเรียนอื่นที่มีอยู่แล้ว`);
        return false;
      }
      return { code, name };
    }
  });

  if (!edited) { openAddTermModal(); return; }

  Swal.fire({ title: 'กำลังบันทึกการแก้ไข...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const oldCode = term.term_code;
    const { error } = await db.from('academic_terms').update({
      term_code: edited.code,
      term_name: edited.name
    }).eq('term_id', termId);
    if (error) throw error;

    // ซิงก์รหัสภาคเรียนในตารางนักศึกษาหากรหัสเปลี่ยน
    if (oldCode !== edited.code) {
      await db.from('learners_students').update({ academic_term: edited.code }).eq('academic_term', oldCode);
    }

    await writeAuditLog('audit', 'แก้ไขข้อมูลภาคเรียน', `แก้ไข ${oldCode} -> ${edited.code} (${edited.name})`);
    await loadMasterData();
    await loadQuotaManagement();
    await loadDashboardData();

    await Swal.fire({ icon: 'success', title: 'แก้ไขข้อมูลภาคเรียนเรียบร้อยแล้ว', timer: 1300, showConfirmButton: false });
    openAddTermModal();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'แก้ไขไม่สำเร็จ', text: err.message });
  }
}

async function deleteTermIfEmpty(termId, termCode, termName) {
  const term = allTerms.find(t => t.term_id === termId);
  if (term && term.is_active) {
    Swal.fire({ icon: 'warning', title: 'ไม่สามารถลบภาคเรียนปัจจุบันได้', text: 'กรุณาสลับไปตั้งภาคเรียนอื่นเป็นภาคเรียนปัจจุบันก่อน' });
    return;
  }

  Swal.fire({ title: `กำลังตรวจสอบข้อมูลในภาคเรียน ${termCode}...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const [recRes, stuRes, dqRes, sqRes, subRes] = await Promise.all([
      db.from('learning_records').select('record_id', { count: 'exact', head: true }).eq('term_id', termId),
      db.from('learners_students').select('student_id', { count: 'exact', head: true }).eq('academic_term', termCode),
      db.from('district_student_quotas').select('quota_id', { count: 'exact', head: true }).eq('term_id', termId),
      db.from('subdistrict_student_quotas').select('sub_quota_id', { count: 'exact', head: true }).eq('term_id', termId),
      db.from('unit_report_submissions').select('submission_id', { count: 'exact', head: true }).eq('term_id', termId)
    ]);

    const cRec = recRes.count || 0;
    const cStu = stuRes.count || 0;
    const cDq = dqRes.count || 0;
    const cSq = sqRes.count || 0;
    const cSub = subRes.count || 0;
    const totalLinked = cRec + cStu + cDq + cSq + cSub;

    if (totalLinked > 0) {
      const details = [];
      if (cRec > 0) details.push(`• ประวัติการเรียน (learning_records): ${cRec} รายการ`);
      if (cStu > 0) details.push(`• รายชื่อนักศึกษา: ${cStu} คน`);
      if (cDq > 0 || cSq > 0) details.push(`• ยอดจัดสรรนักศึกษา: ${cDq + cSq} รายการ`);
      if (cSub > 0) details.push(`• รายงานตรวจรับรอง: ${cSub} รายการ`);

      await Swal.fire({
        icon: 'error',
        title: `ไม่สามารถลบภาคเรียน ${termCode} ได้`,
        html: `<div class="text-left text-xs space-y-2">
          <p class="text-[#B55039] font-medium">พบข้อมูลที่ผูกอยู่กับภาคเรียนนี้จำนวน ${totalLinked.toLocaleString()} รายการ ระบบจึงป้องกันการลบเพื่อรักษาข้อมูล:</p>
          <div class="p-3 rounded-xl bg-[#FFF2EE] border border-[#FBD8CE] space-y-1">${details.join('<br>')}</div>
        </div>`,
        confirmButtonText: 'รับทราบ',
        confirmButtonColor: '#3D7A68'
      });
      openAddTermModal();
      return;
    }

    const confirm = await Swal.fire({
      icon: 'warning',
      title: `ยืนยันลบภาคเรียน ${termCode}?`,
      text: `ไม่พบข้อมูลผูกอยู่ใน "${termName}" ต้องการลบภาคเรียนนี้ออกจากระบบหรือไม่?`,
      showCancelButton: true,
      confirmButtonText: 'ยืนยันลบภาคเรียน',
      confirmButtonColor: '#E07A5F',
      cancelButtonText: 'ยกเลิก'
    });
    if (!confirm.isConfirmed) { openAddTermModal(); return; }

    const { error } = await db.from('academic_terms').delete().eq('term_id', termId);
    if (error) throw error;

    await writeAuditLog('audit', 'ลบภาคเรียนว่าง', `ลบภาคเรียน ${termCode} (${termName})`);
    await loadMasterData();
    await loadQuotaManagement();

    await Swal.fire({ icon: 'success', title: `ลบภาคเรียน ${termCode} เรียบร้อยแล้ว`, timer: 1300, showConfirmButton: false });
    openAddTermModal();
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'ลบภาคเรียนไม่สำเร็จ', text: err.message });
  }
}

async function loadQuotaManagement() {
  const { data: recon } = await db.from('v_quota_reconciliation').select('*').eq('term_id', activeTermId);
  currentProvinceQuotas = recon || [];
  const canEditProv = currentUser && currentUser.role === 'super_admin';

  const tbody = document.getElementById('provinceQuotaBody');
  tbody.innerHTML = currentProvinceQuotas.map(r => {
    const dis = canEditProv ? '' : 'disabled';
    const isBal = r.is_balanced;
    const statusBadge = r.target_total === 0
      ? '<span class="px-2.5 py-1 rounded-full text-[11px] bg-gray-100 text-gray-500">ยังไม่กำหนดยอด</span>'
      : (isBal
        ? '<span class="px-2.5 py-1 rounded-full text-[11px] bg-[#EBF4F0] text-[#2C5C4E] font-medium">ลงตัวครบถ้วน</span>'
        : `<span class="px-2.5 py-1 rounded-full text-[11px] bg-[#FDF0EC] text-[#B55941] font-medium">ไม่ลงตัว (${r.alloc_total}/${r.target_total})</span>`);

    return `
      <tr class="hover:bg-[#FAF8F5]" data-unit-id="${r.unit_id}">
        <td class="px-3 py-2.5 text-xs text-[#6E7B75]">${r.unit_code}</td>
        <td class="px-3 py-2.5 font-medium text-[#2F3633]">${r.unit_name}</td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcProvinceQuotaSums()" class="pq-pri w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${r.target_primary}"></td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcProvinceQuotaSums()" class="pq-jun w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${r.target_junior}"></td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcProvinceQuotaSums()" class="pq-sen w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${r.target_senior}"></td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcProvinceQuotaSums()" class="pq-voc w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${r.target_vocational}"></td>
        <td class="px-3 py-2.5 text-center font-bold text-[#2C5C4E] pq-row-sum">${r.target_total}</td>
        <td class="px-3 py-2.5 text-center">${statusBadge}</td>
      </tr>
    `;
  }).join('');

  recalcProvinceQuotaSums();

  const distSel = document.getElementById('quotaDistrictSelect');
  const provQTab = document.getElementById('qtab-province');
  if (currentUser && currentUser.role === 'district_admin') {
    distSel.value = currentUser.unit_id;
    distSel.disabled = true;
    if (provQTab) provQTab.classList.add('hidden');
    switchQuotaTab('district');
  } else {
    distSel.disabled = false;
    if (provQTab) provQTab.classList.remove('hidden');
  }
}

function recalcProvinceQuotaSums() {
  let sPri = 0, sJun = 0, sSen = 0, sVoc = 0;
  document.querySelectorAll('#provinceQuotaBody tr').forEach(tr => {
    const p = parseInt(tr.querySelector('.pq-pri').value) || 0;
    const j = parseInt(tr.querySelector('.pq-jun').value) || 0;
    const s = parseInt(tr.querySelector('.pq-sen').value) || 0;
    const v = parseInt(tr.querySelector('.pq-voc').value) || 0;
    tr.querySelector('.pq-row-sum').textContent = (p + j + s + v).toLocaleString();
    sPri += p; sJun += j; sSen += s; sVoc += v;
  });
  document.getElementById('prov-sum-primary').textContent = sPri.toLocaleString();
  document.getElementById('prov-sum-junior').textContent = sJun.toLocaleString();
  document.getElementById('prov-sum-senior').textContent = sSen.toLocaleString();
  document.getElementById('prov-sum-vocational').textContent = sVoc.toLocaleString();
  document.getElementById('prov-sum-total').textContent = (sPri + sJun + sSen + sVoc).toLocaleString();
}

async function saveProvinceQuotas() {
  if (!currentUser || currentUser.role !== 'super_admin') return;
  Swal.fire({ title: 'กำลังบันทึกยอดระดับจังหวัด...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  const payload = [];
  document.querySelectorAll('#provinceQuotaBody tr').forEach(tr => {
    payload.push({
      term_id: activeTermId,
      unit_id: parseInt(tr.dataset.unitId),
      target_primary: parseInt(tr.querySelector('.pq-pri').value) || 0,
      target_junior: parseInt(tr.querySelector('.pq-jun').value) || 0,
      target_senior: parseInt(tr.querySelector('.pq-sen').value) || 0,
      target_vocational: parseInt(tr.querySelector('.pq-voc').value) || 0,
      updated_by: currentUser.username,
      updated_at: new Date().toISOString()
    });
  });

  const { error } = await db.from('district_student_quotas').upsert(payload, { onConflict: 'term_id,unit_id' });
  if (error) { Swal.fire({ icon: 'error', title: 'บันทึกไม่สำเร็จ', text: error.message }); return; }

  await loadQuotaManagement();
  await loadDashboardData();
  Swal.fire({ icon: 'success', title: 'บันทึกยอดระดับจังหวัดเรียบร้อย', confirmButtonColor: '#3D7A68' });
}

async function loadSubdistrictQuotaEditor() {
  const unitId = parseInt(document.getElementById('quotaDistrictSelect').value);
  if (!unitId) return;

  const { data: dq } = await db.from('district_student_quotas').select('*').eq('term_id', activeTermId).eq('unit_id', unitId).maybeSingle();
  currentDistrictTarget = {
    primary: dq ? dq.target_primary : 0,
    junior: dq ? dq.target_junior : 0,
    senior: dq ? dq.target_senior : 0,
    vocational: dq ? dq.target_vocational : 0
  };

  const subs = allSubdistricts.filter(s => s.unit_id === unitId);
  const { data: existing } = await db.from('subdistrict_student_quotas').select('*').eq('term_id', activeTermId).eq('unit_id', unitId);
  const quotaMap = {};
  (existing || []).forEach(q => quotaMap[q.subdistrict_id] = q);

  const canEdit = currentUser && (currentUser.role === 'super_admin' || (currentUser.role === 'district_admin' && currentUser.unit_id === unitId));
  const dis = canEdit ? '' : 'disabled';

  const tbody = document.getElementById('subdistrictQuotaBody');
  tbody.innerHTML = subs.map((s, idx) => {
    const q = quotaMap[s.subdistrict_id] || { qty_primary: 0, qty_junior: 0, qty_senior: 0, qty_vocational: 0 };
    const rowSum = (q.qty_primary || 0) + (q.qty_junior || 0) + (q.qty_senior || 0) + (q.qty_vocational || 0);
    let badge = '';
    let rowBg = 'hover:bg-[#FAF8F5]';
    if (s.subdistrict_type === 'prison') {
      badge = '<span class="ml-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FDF0EC] text-[#B55941] border border-[#F5DCD3]">งดเก็บข้อมูล • อำเภอเมืองบันทึก</span>';
      rowBg = 'bg-[#FDF0EC]/30';
    } else if (s.subdistrict_type === 'vocational_special') {
      badge = '<span class="ml-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F4F0FA] text-[#644891] border border-[#E2D8F2]">กลุ่ม ปวช. • อำเภอลี้บันทึก</span>';
      rowBg = 'bg-[#F4F0FA]/30';
    }

    return `
      <tr class="${rowBg}" data-sub-id="${s.subdistrict_id}">
        <td class="px-3 py-2.5 text-center text-xs text-[#6E7B75]">${idx + 1}</td>
        <td class="px-3 py-2.5 font-medium text-[#2F3633]">${s.subdistrict_name}${badge}</td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcSubdistrictReconciliation()" class="sq-pri w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${q.qty_primary || 0}"></td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcSubdistrictReconciliation()" class="sq-jun w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${q.qty_junior || 0}"></td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcSubdistrictReconciliation()" class="sq-sen w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${q.qty_senior || 0}"></td>
        <td class="px-2 py-2"><input type="number" min="0" ${dis} oninput="recalcSubdistrictReconciliation()" class="sq-voc w-full px-2 py-1.5 text-center rounded-lg border border-[#EAE4DC] bg-white disabled:bg-[#FAF8F5]" value="${q.qty_vocational || 0}"></td>
        <td class="px-3 py-2.5 text-center font-bold text-[#2C5C4E] sq-row-sum">${rowSum}</td>
      </tr>
    `;
  }).join('');

  recalcSubdistrictReconciliation();
}

function recalcSubdistrictReconciliation() {
  let aPri = 0, aJun = 0, aSen = 0, aVoc = 0;
  document.querySelectorAll('#subdistrictQuotaBody tr').forEach(tr => {
    const p = parseInt(tr.querySelector('.sq-pri').value) || 0;
    const j = parseInt(tr.querySelector('.sq-jun').value) || 0;
    const s = parseInt(tr.querySelector('.sq-sen').value) || 0;
    const v = parseInt(tr.querySelector('.sq-voc').value) || 0;
    tr.querySelector('.sq-row-sum').textContent = (p + j + s + v).toLocaleString();
    aPri += p; aJun += j; aSen += s; aVoc += v;
  });

  const checks = [
    { key: 'primary', label: 'ประถม', tgt: currentDistrictTarget.primary, alc: aPri },
    { key: 'junior', label: 'ม.ต้น', tgt: currentDistrictTarget.junior, alc: aJun },
    { key: 'senior', label: 'ม.ปลาย', tgt: currentDistrictTarget.senior, alc: aSen },
    { key: 'vocational', label: 'ปวช.', tgt: currentDistrictTarget.vocational, alc: aVoc }
  ];

  let allMatch = true;
  const mismatchMessages = [];

  checks.forEach(c => {
    const diff = c.alc - c.tgt;
    document.getElementById(`rc-tgt-${c.key}`).textContent = c.tgt.toLocaleString();
    document.getElementById(`rc-alc-${c.key}`).textContent = c.alc.toLocaleString();
    const diffEl = document.getElementById(`rc-diff-${c.key}`);

    if (diff === 0) {
      diffEl.textContent = '✓ ลงตัวพอดี (0)';
      diffEl.className = 'mt-1 font-bold text-[#3D7A68]';
    } else if (diff < 0) {
      allMatch = false;
      const msg = `ขาดอีก ${Math.abs(diff)} คน`;
      diffEl.textContent = `⚠ ${msg}`;
      diffEl.className = 'mt-1 font-bold text-[#B55941]';
      mismatchMessages.push(`• ระดับ${c.label}: จัดสรรแล้ว ${c.alc} จากเป้า ${c.tgt} (${msg})`);
    } else {
      allMatch = false;
      const msg = `เกินมา ${diff} คน`;
      diffEl.textContent = `⚠ ${msg}`;
      diffEl.className = 'mt-1 font-bold text-[#B55941]';
      mismatchMessages.push(`• ระดับ${c.label}: จัดสรรแล้ว ${c.alc} จากเป้า ${c.tgt} (${msg})`);
    }
  });

  const banner = document.getElementById('reconciliationBanner');
  const badge = document.getElementById('reconStatusBadge');
  if (allMatch) {
    banner.className = 'p-4 rounded-2xl border bg-[#EBF4F0]/50 border-[#C6DFD5]';
    badge.className = 'px-3 py-1 rounded-full text-xs font-semibold bg-[#3D7A68] text-white';
    badge.textContent = '✓ ยอดลงตัวครบทั้ง 4 ระดับ (พร้อมบันทึก)';
  } else {
    banner.className = 'p-4 rounded-2xl border bg-[#FDF0EC]/70 border-[#F2C3B5]';
    badge.className = 'px-3 py-1 rounded-full text-xs font-semibold bg-[#E07A5F] text-white';
    badge.textContent = '⚠ ยอดยังไม่ลงตัวกับที่จังหวัดกำหนด';
  }
  return { allMatch, mismatchMessages };
}

async function saveSubdistrictQuotas() {
  const unitId = parseInt(document.getElementById('quotaDistrictSelect').value);
  const { allMatch, mismatchMessages } = recalcSubdistrictReconciliation();

  if (!allMatch) {
    Swal.fire({
      icon: 'warning',
      title: 'ไม่สามารถบันทึกได้: จำนวนไม่ลงตัว!',
      html: `<div class="text-left text-sm space-y-1.5">
        <p class="text-[#B55941] font-medium">กรุณาปรับยอดรายตำบลให้ตรงกับยอดรวมที่จังหวัดกำหนดในทุกระดับชั้น:</p>
        <div class="p-3 rounded-xl bg-[#FDF0EC] text-xs space-y-1">${mismatchMessages.join('<br>')}</div>
      </div>`,
      confirmButtonText: 'กลับไปแก้ไขตัวเลข',
      confirmButtonColor: '#E07A5F'
    });
    return;
  }

  Swal.fire({ title: 'กำลังบันทึกยอดจัดสรรรายตำบล...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  const payload = [];
  document.querySelectorAll('#subdistrictQuotaBody tr').forEach(tr => {
    payload.push({
      term_id: activeTermId,
      unit_id: unitId,
      subdistrict_id: parseInt(tr.dataset.subId),
      qty_primary: parseInt(tr.querySelector('.sq-pri').value) || 0,
      qty_junior: parseInt(tr.querySelector('.sq-jun').value) || 0,
      qty_senior: parseInt(tr.querySelector('.sq-sen').value) || 0,
      qty_vocational: parseInt(tr.querySelector('.sq-voc').value) || 0,
      updated_by: currentUser ? currentUser.username : 'system',
      updated_at: new Date().toISOString()
    });
  });

  const { error } = await db.from('subdistrict_student_quotas').upsert(payload, { onConflict: 'term_id,subdistrict_id' });
  if (error) { Swal.fire({ icon: 'error', title: 'บันทึกไม่สำเร็จ', text: error.message }); return; }

  await loadQuotaManagement();
  await loadDashboardData();
  Swal.fire({ icon: 'success', title: 'บันทึกยอดรายตำบลสำเร็จ!', confirmButtonColor: '#3D7A68' });
}

// ======================== COURSE CATALOG MANAGEMENT (IMPORT EXCEL / EDIT / DELETE) ========================
function ensureCourseCatalogToolbarButtons() {
  const addBtn = document.getElementById('btnAddCourse');
  if (!addBtn || !addBtn.parentElement) return;
  const isSuper = currentUser && currentUser.role === 'super_admin';

  if (!document.getElementById('btnImportCoursesExcel')) {
    const wrap = addBtn.parentElement;
    wrap.classList.add('flex', 'flex-wrap', 'items-center', 'gap-2');

    const impBtn = document.createElement('button');
    impBtn.id = 'btnImportCoursesExcel';
    impBtn.type = 'button';
    impBtn.onclick = openBulkImportCoursesModal;
    impBtn.className = 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#D97706] text-white text-xs font-medium hover:bg-[#B45309] transition shadow-xs';
    impBtn.innerHTML = '📥 อัปโหลดหลักสูตรจาก Excel';
    if (!isSuper) impBtn.classList.add('hidden');
    wrap.insertBefore(impBtn, addBtn);

    const expBtn = document.createElement('button');
    expBtn.id = 'btnExportCoursesExcel';
    expBtn.type = 'button';
    expBtn.onclick = exportCoursesCatalogExcel;
    expBtn.className = 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#EAE4DC] text-[#2C5C4E] text-xs font-medium hover:bg-[#FAF8F5] transition';
    expBtn.innerHTML = '📤 ส่งออก Excel หลักสูตร';
    wrap.insertBefore(expBtn, impBtn);
  } else {
    document.getElementById('btnImportCoursesExcel').classList.toggle('hidden', !isSuper);
  }
}

function renderCourseCatalogTable() {
  ensureCourseCatalogToolbarButtons();
  const kw = (document.getElementById('catalogSearchInput').value || '').toLowerCase().trim();
  const typeFilter = document.getElementById('catalogTypeFilter').value;
  const isSuper = currentUser && currentUser.role === 'super_admin';

  const filtered = allCourses.filter(c => {
    const matchKw = (c.course_name || '').toLowerCase().includes(kw)
      || (c.description || '').toLowerCase().includes(kw)
      || (c.source_origin || '').toLowerCase().includes(kw);
    const matchType = !typeFilter || c.course_type === typeFilter;
    return matchKw && matchType;
  });

  const tbody = document.getElementById('courseCatalogBody');
  const tbl = tbody?.closest('table');
  if (tbl) {
    if (tbl.parentElement) tbl.parentElement.classList.add('overflow-x-auto');
    tbl.querySelectorAll('thead th').forEach(th => {
      th.classList.add('whitespace-nowrap');
      th.style.whiteSpace = 'nowrap';
    });
  }
  tbody.innerHTML = filtered.map(c => {
    const sourceTag = c.source_origin
      ? `<span class="inline-flex items-center whitespace-nowrap ml-1.5 px-2 py-0.5 rounded-full bg-[#F5F1FF] text-[#6649AD] text-[10px] font-medium align-middle" style="white-space:nowrap;">${c.source_origin}</span>`
      : '';
    return `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 text-center text-xs text-[#6E7B75] whitespace-nowrap tabular-nums" style="white-space:nowrap;">${c.export_course_code || c.course_order}</td>
        <td class="px-3 py-2.5 min-w-[260px]">
          <p class="font-medium text-[#2F3633] leading-snug">${c.course_name}${sourceTag}</p>
          ${c.description ? `<p class="text-[11px] text-[#6E7B75] mt-0.5 leading-relaxed">${c.description}</p>` : ''}
        </td>
        <td class="px-3 py-2.5 text-center text-xs whitespace-nowrap" style="white-space:nowrap;">
          <span class="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#FAF8F5] border border-[#EAE4DC] text-[#4A5550] font-medium whitespace-nowrap" style="white-space:nowrap;">${c.course_type || '-'}</span>
        </td>
        <td class="px-3 py-2.5 text-center text-xs whitespace-nowrap" style="white-space:nowrap;">
          ${c.has_certificate
            ? '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#EEFAF5] text-[#277358] font-medium whitespace-nowrap" style="white-space:nowrap;">มีใบรับรอง</span>'
            : '<span class="text-gray-400 whitespace-nowrap" style="white-space:nowrap;">ไม่มี</span>'}
        </td>
        <td class="px-3 py-2.5 text-center text-xs whitespace-nowrap tabular-nums" style="white-space:nowrap;">${c.lesson_count || 0}</td>
        <td class="px-3 py-2.5 text-center text-xs whitespace-nowrap tabular-nums" style="white-space:nowrap;">${c.learning_hours || 0}</td>
        <td class="px-3 py-2.5 text-center text-xs whitespace-nowrap" style="white-space:nowrap;">
          ${c.is_reportable
            ? '<span class="inline-flex items-center text-[#3D7A68] font-medium whitespace-nowrap" style="white-space:nowrap;">● เปิด</span>'
            : '<span class="inline-flex items-center text-gray-400 whitespace-nowrap" style="white-space:nowrap;">● ปิด</span>'}
        </td>
        <td class="px-3 py-2.5 text-center whitespace-nowrap" style="white-space:nowrap;">
          ${isSuper
            ? `<div class="inline-flex items-center justify-center gap-1.5 flex-nowrap" style="white-space:nowrap;">
                 <button onclick="openCourseModal(${c.course_id})" class="px-2.5 py-1 rounded-lg bg-[#EBF4F0] text-[#2C5C4E] text-xs font-medium hover:bg-[#D4E6DF] whitespace-nowrap" style="white-space:nowrap;">แก้ไข</button>
                 <button onclick="deleteCourseRecord(${c.course_id})" class="px-2.5 py-1 rounded-lg bg-[#FFF2EE] text-[#B55039] border border-[#FBD8CE] text-xs font-medium hover:bg-[#FDE4DC] whitespace-nowrap" style="white-space:nowrap;">ลบ</button>
               </div>`
            : '<span class="text-xs text-gray-400">-</span>'}
        </td>
      </tr>
    `;
  }).join('');
}

async function openCourseModal(courseId = null) {
  const existing = courseId ? allCourses.find(c => c.course_id === courseId) : null;
  const nextOrder = allCourses.length ? Math.max(...allCourses.map(c => c.course_order || 0)) + 1 : 147;
  const nextExport = allCourses.length ? Math.max(...allCourses.map(c => c.export_course_code || 0)) + 1 : 151;

  const { value: val } = await Swal.fire({
    title: existing ? 'แก้ไขหลักสูตรและรายละเอียด' : 'เพิ่มหลักสูตรใหม่',
    width: 600,
    html: `
      <div class="text-left space-y-3 text-xs">
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block font-medium text-gray-600 mb-1">รหัสหลักสูตร (Export Code)</label><input id="mc-code" type="number" class="w-full px-3 py-2 border rounded-xl" value="${existing ? (existing.export_course_code || '') : nextExport}"></div>
          <div><label class="block font-medium text-gray-600 mb-1">ประเภท</label>
            <select id="mc-type" class="w-full px-3 py-2 border rounded-xl">
              <option value="หลักสูตรการอบรม" ${existing?.course_type === 'หลักสูตรการอบรม' ? 'selected' : ''}>หลักสูตรการอบรม</option>
              <option value="คลิปสั้น" ${existing?.course_type === 'คลิปสั้น' ? 'selected' : ''}>คลิปสั้น</option>
              <option value="เนื้อหาเรียนรู้" ${existing?.course_type === 'เนื้อหาเรียนรู้' ? 'selected' : ''}>เนื้อหาเรียนรู้</option>
            </select>
          </div>
        </div>
        <div><label class="block font-medium text-gray-600 mb-1">ชื่อหลักสูตร / บทเรียน *</label><input id="mc-name" type="text" class="w-full px-3 py-2 border rounded-xl" value="${existing ? existing.course_name.replace(/"/g, '&quot;') : ''}" placeholder="ระบุชื่อหลักสูตร"></div>
        <div><label class="block font-medium text-gray-600 mb-1">รายละเอียด / คำอธิบายหลักสูตร</label><textarea id="mc-desc" rows="2" class="w-full px-3 py-2 border rounded-xl">${existing?.description || ''}</textarea></div>
        <div class="grid grid-cols-3 gap-3">
          <div><label class="block font-medium text-gray-600 mb-1">จำนวนบทเรียน</label><input id="mc-lessons" type="number" min="0" class="w-full px-3 py-2 border rounded-xl" value="${existing ? existing.lesson_count : 1}"></div>
          <div><label class="block font-medium text-gray-600 mb-1">ชั่วโมงเรียน</label><input id="mc-hours" type="number" step="0.01" min="0" class="w-full px-3 py-2 border rounded-xl" value="${existing ? existing.learning_hours : 1.00}"></div>
          <div><label class="block font-medium text-gray-600 mb-1">เวลาเรียน (ข้อความ)</label><input id="mc-dur" type="text" class="w-full px-3 py-2 border rounded-xl" value="${existing?.duration_text || ''}" placeholder="เช่น 1 ชม."></div>
        </div>
        <div><label class="block font-medium text-gray-600 mb-1">ที่มาของหลักสูตร</label><input id="mc-source" type="text" class="w-full px-3 py-2 border rounded-xl" value="${String(existing?.source_origin || 'เพิ่มเติมโดยจังหวัดลำพูน').replace(/"/g, '&quot;')}" placeholder="เช่น ส่วนกลาง, แคตาล็อก AiPASS, จังหวัดลำพูน"></div>
        <div class="flex items-center gap-6 pt-1">
          <label class="inline-flex items-center gap-2"><input id="mc-cert" type="checkbox" ${existing?.has_certificate ? 'checked' : ''}> มีใบรับรอง</label>
          <label class="inline-flex items-center gap-2"><input id="mc-rep" type="checkbox" ${existing ? (existing.is_reportable ? 'checked' : '') : 'checked'}> เปิดให้รายงาน</label>
        </div>
      </div>
    `,
    confirmButtonText: 'บันทึกหลักสูตร',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const name = document.getElementById('mc-name').value.trim();
      if (!name) { Swal.showValidationMessage('กรุณาระบุชื่อหลักสูตร'); return false; }
      return {
        export_course_code: parseInt(document.getElementById('mc-code').value) || null,
        course_type: document.getElementById('mc-type').value,
        course_name: name,
        description: document.getElementById('mc-desc').value.trim() || null,
        lesson_count: parseInt(document.getElementById('mc-lessons').value) || 0,
        learning_hours: parseFloat(document.getElementById('mc-hours').value) || 0,
        duration_text: document.getElementById('mc-dur').value.trim() || null,
        has_certificate: document.getElementById('mc-cert').checked,
        is_reportable: document.getElementById('mc-rep').checked,
        source_origin: (document.getElementById('mc-source')?.value || '').trim() || 'เพิ่มเติมโดยจังหวัดลำพูน'
      };
    }
  });
  if (!val) return;

  let err;
  if (existing) ({ error: err } = await db.from('master_courses').update(val).eq('course_id', existing.course_id));
  else { val.course_order = nextOrder; ({ error: err } = await db.from('master_courses').insert([val])); }

  if (err) { Swal.fire({ icon: 'error', title: 'บันทึกหลักสูตรไม่สำเร็จ', text: err.message }); return; }
  await writeAuditLog('audit', existing ? 'แก้ไขข้อมูลหลักสูตร' : 'เพิ่มหลักสูตรใหม่', `${val.course_name} (${val.course_type})`);
  await reloadCoursesMaster();
  renderCourseCatalogTable();
  Swal.fire({ icon: 'success', title: 'บันทึกข้อมูลหลักสูตรเรียบร้อยแล้ว', confirmButtonColor: '#3D7A68' });
}

async function deleteCourseRecord(courseId) {
  if (!currentUser || currentUser.role !== 'super_admin') return;
  const courseObj = allCourses.find(c => c.course_id === courseId);
  const courseName = courseObj ? courseObj.course_name : `ID:${courseId}`;

  const confirm = await Swal.fire({
    icon: 'warning',
    title: 'ยืนยันลบหลักสูตรนี้?',
    html: `<p class="text-xs text-[#7A3525] p-3 rounded-xl bg-[#FFF2EE] border border-[#FBD8CE]">ต้องการลบหลักสูตร <strong>${courseName}</strong> ออกจากระบบหรือไม่?</p><p class="text-[11px] text-[#6E7B75] mt-2">หากมีผู้เรียนบันทึกจบหลักสูตรนี้แล้ว ระบบจะแจ้งเตือนและให้เลือก "ปิดการรายงาน" แทนเพื่อไม่ให้สถิติผู้เรียนหาย</p>`,
    showCancelButton: true,
    confirmButtonText: 'ยืนยันลบหลักสูตร',
    confirmButtonColor: '#E07A5F',
    cancelButtonText: 'ยกเลิก'
  });
  if (!confirm.isConfirmed) return;

  Swal.fire({ title: 'กำลังตรวจสอบและลบหลักสูตร...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  const { data: rpcRes, error } = await db.rpc('rpc_delete_course', {
    p_session_token: getSessionToken(),
    p_course_id: courseId,
    p_deactivate_only: false
  });
  if (await handleSessionExpiredIfNeeded(rpcRes)) return;

  if (!error && rpcRes && rpcRes.code === 'HAS_RECORDS') {
    const opt = await Swal.fire({
      icon: 'info',
      title: `หลักสูตรนี้มีผู้เรียนจบแล้ว ${rpcRes.record_count || ''} รายการ`,
      text: 'ไม่สามารถลบถาวรได้เพื่อรักษาประวัติการเรียนของผู้เข้าอบรม ต้องการ "ปิดการรายงาน" (ซ่อนจากแบบฟอร์มรายงานผล) แทนหรือไม่?',
      showCancelButton: true,
      confirmButtonText: 'ปิดการรายงานแทน',
      confirmButtonColor: '#3D7A68',
      cancelButtonText: 'ยกเลิก'
    });
    if (!opt.isConfirmed) return;

    const { data: deactRes, error: deactErr } = await db.rpc('rpc_delete_course', {
      p_session_token: getSessionToken(),
      p_course_id: courseId,
      p_deactivate_only: true
    });
    if (await handleSessionExpiredIfNeeded(deactRes)) return;
    if (deactErr || !deactRes || !deactRes.ok) {
      Swal.fire({ icon: 'error', title: 'ปิดการรายงานไม่สำเร็จ', text: (deactRes && deactRes.message) || (deactErr && deactErr.message) });
      return;
    }
    await writeAuditLog('audit', 'ปิดการรายงานหลักสูตร', `ปิดการรายงานหลักสูตร: ${courseName}`);
    await reloadCoursesMaster();
    renderCourseCatalogTable();
    Swal.fire({ icon: 'success', title: 'ปิดการรายงานหลักสูตรเรียบร้อยแล้ว', timer: 1300, showConfirmButton: false });
    return;
  }

  if (error || !rpcRes || !rpcRes.ok) {
    Swal.fire({ icon: 'error', title: 'ลบหลักสูตรไม่สำเร็จ', text: (rpcRes && rpcRes.message) || (error && error.message) || 'ไม่สามารถลบหลักสูตรได้' });
    return;
  }

  await writeAuditLog('audit', 'ลบหลักสูตรออกจากแคตาล็อก', `ลบหลักสูตร: ${courseName}`);
  await reloadCoursesMaster();
  renderCourseCatalogTable();
  Swal.fire({ icon: 'success', title: 'ลบหลักสูตรเรียบร้อยแล้ว', timer: 1300, showConfirmButton: false });
}

function exportCoursesCatalogExcel() {
  if (!allCourses.length) {
    Swal.fire('ไม่พบข้อมูล', 'ยังไม่มีรายชื่อหลักสูตรสำหรับส่งออก', 'info');
    return;
  }
  const rows = allCourses.map((c, i) => ({
    'ลำดับ': c.export_course_code || c.course_order || (i + 1),
    'ชื่อหลักสูตร/บทเรียน': c.course_name || '',
    'ประเภท': c.course_type || 'หลักสูตรการอบรม',
    'ใบรับรอง': c.has_certificate ? 'มี' : 'ไม่มี',
    'จำนวนบทเรียน': Number(c.lesson_count || 0),
    'ชั่วโมงเรียน': Number(c.learning_hours || 0),
    'เวลาเรียน': c.duration_text || '',
    'ให้รายงาน': c.is_reportable ? 'เปิด' : 'ปิด',
    'ที่มา': c.source_origin || '',
    'รายละเอียด': c.description || ''
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [{ wch: 8 }, { wch: 48 }, { wch: 18 }, { wch: 10 }, { wch: 13 }, { wch: 13 }, { wch: 18 }, { wch: 10 }, { wch: 18 }, { wch: 45 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'รายชื่อหลักสูตร');
  XLSX.writeFile(wb, `รายชื่อหลักสูตรและบทเรียน_AiPass_ลำพูน.xlsx`);
}

async function openBulkImportCoursesModal() {
  if (!currentUser || currentUser.role !== 'super_admin') {
    Swal.fire({ icon: 'warning', title: 'เฉพาะแอดมินจังหวัด', text: 'เฉพาะผู้ดูแลระบบระดับจังหวัดเท่านั้นที่สามารถนำเข้าหลักสูตรได้', confirmButtonColor: '#3D7A68' });
    return;
  }

  const { value: formRes } = await Swal.fire({
    title: 'อัปโหลด / อัปเดตรายชื่อหลักสูตรจากไฟล์ Excel',
    width: 620,
    html: `
      <div class="text-left text-xs space-y-3">
        <div class="p-3 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C] space-y-1">
          <p class="font-semibold">รองรับไฟล์หลักสูตรจากภาค / ส่วนกลางได้โดยตรงทันที (ไม่ต้องลบหัวตารางด้านบนออก)</p>
          <p>ระบบจะตรวจจับแถวหัวคอลัมน์อัตโนมัติ: <code>ลำดับ</code>, <code>ชื่อหลักสูตร/บทเรียน</code>, <code>ประเภท</code>, <code>ใบรับรอง</code> (มี/ไม่มี), <code>จำนวนบทเรียน</code>, <code>ชั่วโมงเรียน</code>, <code>เวลาเรียน</code>, <code>ให้รายงาน</code> (เปิด/ปิด), <code>ที่มา</code>, <code>รายละเอียด</code></p>
        </div>
        <div>
          <label class="block font-medium text-gray-700 mb-1">เลือกไฟล์ Excel รายชื่อหลักสูตร (.xlsx / .xls / .csv) *</label>
          <input id="bulk-courses-file" type="file" accept=".xlsx,.xls,.csv" class="w-full text-xs border border-[#EAE4DC] rounded-xl p-2 bg-[#FAF8F5]">
        </div>
        <label class="flex items-start gap-2 p-2.5 rounded-xl bg-[#FFF9EB] border border-[#FAE5B4] text-[#855A18] cursor-pointer">
          <input type="checkbox" id="bulk-courses-update-existing" checked class="mt-0.5 rounded accent-[#D97706]">
          <span>อัปเดตข้อมูลหลักสูตรเดิมที่มีชื่อตรงกันในระบบให้เป็นเวอร์ชันล่าสุดตามไฟล์นี้ด้วย <em>(หากไม่ติ๊ก จะเพิ่มเฉพาะหลักสูตรใหม่เท่านั้น)</em></span>
        </label>
      </div>
    `,
    confirmButtonText: 'อ่านไฟล์และตรวจสอบหลักสูตร',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const inp = document.getElementById('bulk-courses-file');
      if (!inp || !inp.files || !inp.files.length) {
        Swal.showValidationMessage('กรุณาเลือกไฟล์ Excel รายชื่อหลักสูตรก่อน');
        return false;
      }
      return {
        file: inp.files[0],
        updateExisting: !!document.getElementById('bulk-courses-update-existing')?.checked
      };
    }
  });
  if (!formRes) return;

  Swal.fire({ title: 'กำลังอ่านและวิเคราะห์ไฟล์หลักสูตร...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  try {
    const buf = await formRes.file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const targetSheetName = wb.SheetNames.find(n => /หลักสูตร|course/i.test(n)) || wb.SheetNames[0];
    const sheet = wb.Sheets[targetSheetName];
    const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

    if (!aoa.length) {
      Swal.fire('ไม่พบข้อมูลในไฟล์', 'ชีตที่เลือกไม่มีข้อมูล', 'warning');
      return;
    }

    // ตรวจหาแถวหัวคอลัมน์จริงอัตโนมัติ (ข้ามแถวชื่อรายงาน/ขอบเขตด้านบน เช่น ไฟล์ของภาคที่หัวตารางอยู่แถวที่ 4)
    const exactNameCols = new Set(['ชื่อหลักสูตร/บทเรียน', 'ชื่อหลักสูตร', 'หลักสูตร', 'course_name']);
    const auxCols = new Set(['ลำดับ', 'รหัสหลักสูตร', 'ประเภท', 'ใบรับรอง', 'จำนวนบทเรียน', 'ชั่วโมงเรียน', 'เวลาเรียน', 'ให้รายงาน', 'ที่มา', 'รายละเอียด', 'course_type', 'learning_hours']);
    let headerIdx = -1;
    for (let r = 0; r < Math.min(15, aoa.length); r++) {
      const cells = (aoa[r] || []).map(c => String(c || '').trim()).filter(Boolean);
      const hasName = cells.some(c => exactNameCols.has(c));
      const auxCnt = cells.filter(c => auxCols.has(c)).length;
      if (hasName && (auxCnt >= 1 || cells.length >= 2)) {
        headerIdx = r;
        break;
      }
    }

    if (headerIdx === -1) {
      Swal.fire({
        icon: 'error',
        title: 'ไม่พบหัวคอลัมน์ชื่อหลักสูตร',
        text: 'กรุณาตรวจสอบว่าในไฟล์มีคอลัมน์ชื่อ "ชื่อหลักสูตร/บทเรียน" หรือ "ชื่อหลักสูตร"'
      });
      return;
    }

    const headers = (aoa[headerIdx] || []).map(h => String(h || '').trim());
    const getCell = (rowArr, names) => {
      for (const n of names) {
        const idx = headers.indexOf(n);
        if (idx !== -1 && rowArr[idx] !== undefined && String(rowArr[idx]).trim() !== '') {
          return String(rowArr[idx]).trim();
        }
      }
      return '';
    };

    const existingNamesSet = new Set(allCourses.map(c => String(c.course_name || '').trim().toLowerCase()));
    const seenInFile = new Set();
    const parsedCourses = [];
    let newCnt = 0, updateCnt = 0, closedCnt = 0;

    for (let i = headerIdx + 1; i < aoa.length; i++) {
      const rowArr = aoa[i] || [];
      const name = getCell(rowArr, ['ชื่อหลักสูตร/บทเรียน', 'ชื่อหลักสูตร', 'หลักสูตร', 'course_name']);
      if (!name) continue;

      const normKey = name.toLowerCase();
      if (seenInFile.has(normKey)) continue;
      seenInFile.add(normKey);

      const codeRaw = getCell(rowArr, ['ลำดับ', 'รหัสหลักสูตร', 'export_course_code']);
      const codeNum = parseInt(codeRaw);
      const typeRaw = getCell(rowArr, ['ประเภท', 'course_type']) || 'หลักสูตรการอบรม';
      const certRaw = getCell(rowArr, ['ใบรับรอง', 'has_certificate']).toLowerCase();
      const hasCert = ['มี', 'true', '1', 'yes', '✓'].includes(certRaw);
      const lessonsNum = Math.max(0, parseInt(getCell(rowArr, ['จำนวนบทเรียน', 'lesson_count'])) || 0);
      const hoursNum = Math.max(0, parseFloat(getCell(rowArr, ['ชั่วโมงเรียน', 'learning_hours'])) || 0);
      const durText = getCell(rowArr, ['เวลาเรียน', 'duration_text']);
      const repRaw = getCell(rowArr, ['ให้รายงาน', 'is_reportable']).toLowerCase();
      const isRep = !['ปิด', 'false', '0', 'no'].includes(repRaw);
      const sourceRaw = getCell(rowArr, ['ที่มา', 'source_origin']) || 'นำเข้าจากไฟล์ภาค/ส่วนกลาง';
      const descRaw = getCell(rowArr, ['รายละเอียด', 'description']);

      if (existingNamesSet.has(normKey)) updateCnt++;
      else newCnt++;
      if (!isRep) closedCnt++;

      parsedCourses.push({
        export_course_code: Number.isFinite(codeNum) && codeNum > 0 ? codeNum : null,
        course_name: name,
        course_type: typeRaw,
        has_certificate: hasCert,
        lesson_count: lessonsNum,
        learning_hours: Number(hoursNum.toFixed(2)),
        duration_text: durText || null,
        is_reportable: isRep,
        source_origin: sourceRaw,
        description: descRaw || null
      });
    }

    if (!parsedCourses.length) {
      Swal.fire('ไม่พบรายการหลักสูตร', 'ไม่พบแถวข้อมูลหลักสูตรที่พร้อมนำเข้าในไฟล์นี้', 'warning');
      return;
    }

    const previewConfirm = await Swal.fire({
      icon: 'question',
      title: `ยืนยันนำเข้าหลักสูตร ${parsedCourses.length.toLocaleString()} รายการ?`,
      width: 580,
      html: `
        <div class="text-left text-xs space-y-2.5">
          <div class="grid grid-cols-3 gap-2 text-center">
            <div class="p-2.5 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC]">
              <p class="text-[11px] text-[#277358]">หลักสูตรใหม่</p>
              <p class="text-lg font-bold text-[#1B4E3C]">+${newCnt.toLocaleString()}</p>
            </div>
            <div class="p-2.5 rounded-xl bg-[#F0F7FF] border border-[#C7E0FF]">
              <p class="text-[11px] text-[#3568A3]">${formRes.updateExisting ? 'อัปเดตของเดิม' : 'ข้ามของเดิม'}</p>
              <p class="text-lg font-bold text-[#1E436B]">${updateCnt.toLocaleString()}</p>
            </div>
            <div class="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
              <p class="text-[11px] text-[#6E7B75]">สถานะปิดรายงาน</p>
              <p class="text-lg font-bold text-[#4A5550]">${closedCnt.toLocaleString()}</p>
            </div>
          </div>
          <p class="text-[11px] text-[#6E7B75]">อ่านจากชีต: <strong>${targetSheetName}</strong> (พบหัวตารางที่แถวที่ ${headerIdx + 1}) · ตัวอย่างหลักสูตรแรก: <em>${parsedCourses[0].course_name}</em></p>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: `ยืนยันนำเข้า ${parsedCourses.length} หลักสูตร`,
      confirmButtonColor: '#3D7A68',
      cancelButtonText: 'ยกเลิก'
    });
    if (!previewConfirm.isConfirmed) return;

    Swal.fire({ title: `กำลังบันทึกหลักสูตร ${parsedCourses.length} รายการ...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    let totalIns = 0, totalUpd = 0, totalSkip = 0;
    const batchSize = 100;
    for (let i = 0; i < parsedCourses.length; i += batchSize) {
      const chunk = parsedCourses.slice(i, i + batchSize);
      const { data: rpcRes, error } = await db.rpc('rpc_upsert_courses_bulk', {
        p_session_token: getSessionToken(),
        p_rows: chunk,
        p_update_existing: formRes.updateExisting
      });
      if (error) throw error;
      if (await handleSessionExpiredIfNeeded(rpcRes)) return;
      if (!rpcRes || !rpcRes.ok) throw new Error((rpcRes && rpcRes.message) || 'นำเข้าหลักสูตรไม่สำเร็จ');
      totalIns += Number(rpcRes.inserted || 0);
      totalUpd += Number(rpcRes.updated || 0);
      totalSkip += Number(rpcRes.skipped || 0);
    }

    await writeAuditLog('audit', 'นำเข้าหลักสูตรแบบกลุ่ม (Excel)', `ไฟล์ ${formRes.file.name}: เพิ่มใหม่ ${totalIns}, อัปเดต ${totalUpd}, ข้าม ${totalSkip}`);
    await reloadCoursesMaster();
    renderCourseCatalogTable();

    Swal.fire({
      icon: 'success',
      title: 'อัปเดตหลักสูตรจากไฟล์ Excel สำเร็จ!',
      html: `<p class="text-sm">เพิ่มหลักสูตรใหม่ <strong>${totalIns}</strong> รายการ · อัปเดตหลักสูตรเดิม <strong>${totalUpd}</strong> รายการ${totalSkip ? ` · ข้าม ${totalSkip} รายการ` : ''}</p>`,
      confirmButtonColor: '#3D7A68'
    });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'นำเข้าหลักสูตรไม่สำเร็จ', text: err.message });
  }
}

// ======================== SMART MULTI-SELECT & ONBOARDING FORMS ========================
const selectedCoursesMap = { staff: new Set(), student: new Set(), public: new Set() };

// ======================== STAFF ROSTER PICKER (138+ คน) & ADD NEW STAFF ========================
async function loadStaffRosterForForm() {
  try {
    const unitSel = document.getElementById('staff_unit_id');
    const access = getUserAccessScope();
    const targetUnitId = !access.canSelectUnit && access.lockedUnitId
      ? parseInt(access.lockedUnitId)
      : (unitSel && unitSel.value ? parseInt(unitSel.value) : null);

    const panel = document.getElementById('staff-roster-panel');
    const { data } = await fetchAllRows(() => {
      let q = db.from('v_users_staff_public')
        .select('*')
        .eq('role', 'staff')
        .eq('is_active', true)
        .order('full_name');
      if (targetUnitId) q = q.eq('unit_id', targetUnitId);
      return q;
    });
    staffRosterCache = data || [];

    // ถ้าเป็นบัญชีบุคลากร (role === 'staff') ให้ซ่อนแผงสลับโหมด และดึงค่าเดิมที่เคยบันทึกไว้มาเติมในฟอร์มให้อัตโนมัติ
    const isSelfStaff = !!(currentUser && currentUser.role === 'staff');
    if (panel) {
      panel.classList.toggle('hidden', isSelfStaff);
    }

    const cntEl = document.getElementById('staff-roster-count');
    if (cntEl) cntEl.textContent = staffRosterCache.length.toLocaleString();

    filterStaffRosterSelect();

    if (isSelfStaff) {
      const me = staffRosterCache.find(s => String(s.staff_id) === String(currentUser.staff_id)) || currentUser;
      const selIdEl = document.getElementById('staff_selected_id');
      if (selIdEl) selIdEl.value = me.staff_id || currentUser.staff_id;
      applyStaffRecordToForm(me);
      await loadStaffCompletedCourses(me.staff_id || currentUser.staff_id);
    }
  } catch (err) {
    console.warn('Load staff roster error:', err.message);
  }
}

async function loadStaffCompletedCourses(staffId) {
  staffCompletedCourseIds = new Set();
  if (!staffId) {
    renderMultiCourseList('staff');
    return;
  }
  try {
    const { data } = await db.from('learning_records')
      .select('course_id')
      .eq('term_id', activeTermId)
      .eq('learner_type', 'staff')
      .eq('learner_ref_id', parseInt(staffId))
      .eq('record_mode', 'course_completed');
    (data || []).forEach(r => { if (r.course_id) staffCompletedCourseIds.add(r.course_id); });
  } catch (e) {
    console.warn('Load staff completed courses skipped:', e.message);
  }
  renderMultiCourseList('staff');
}

function onStaffFormUnitChange() {
  populateSubdistricts('staff_unit_id', 'staff_subdistrict_id', false);
  if (staffFormMode === 'existing') {
    const selIdEl = document.getElementById('staff_selected_id');
    if (selIdEl) selIdEl.value = '';
  }
  loadStaffRosterForForm();
}

function setStaffFormMode(mode) {
  staffFormMode = mode;
  const btnEx = document.getElementById('staff-mode-existing');
  const btnNew = document.getElementById('staff-mode-new');
  const pickerWrap = document.getElementById('staff-roster-picker-wrap');
  const newHint = document.getElementById('staff-new-mode-hint');
  const badge = document.getElementById('staff-mode-badge');

  if (btnEx) btnEx.classList.toggle('active', mode === 'existing');
  if (btnNew) btnNew.classList.toggle('active', mode === 'new');
  if (pickerWrap) pickerWrap.classList.toggle('hidden', mode !== 'existing');
  if (newHint) newHint.classList.toggle('hidden', mode !== 'new');
  if (badge) {
    badge.textContent = mode === 'new'
      ? 'โหมดเพิ่มบุคลากรใหม่ (สร้างรายชื่อ + บัญชีอัตโนมัติ)'
      : 'โหมดอัปเดตรายชื่อเดิม (ไม่ซ้ำซ้อน)';
  }

  const selIdEl = document.getElementById('staff_selected_id');
  const selDrop = document.getElementById('staff-roster-select');
  const nameEl = document.getElementById('staff_full_name');
  const posEl = document.getElementById('staff_position');
  if (mode === 'new') {
    if (selIdEl) selIdEl.value = '';
    if (selDrop) selDrop.value = '';
    if (nameEl) { nameEl.value = ''; nameEl.focus(); }
    if (posEl) posEl.value = '';
  }
}

function filterStaffRosterSelect() {
  const sel = document.getElementById('staff-roster-select');
  if (!sel) return;
  const kw = (document.getElementById('staff-roster-search')?.value || '').toLowerCase().trim();
  const access = getUserAccessScope();
  const showFull = canViewPersonalNames();

  let list = staffRosterCache.filter(s => {
    if (!kw) return true;
    const searchableName = showFull ? (s.full_name || '') : formatFirstNameOnly(s.full_name);
    const searchableUser = showFull ? (s.username || '') : '';
    const hay = `${searchableName} ${s.position || ''} ${s.staff_category || ''} ${searchableUser}`.toLowerCase();
    return hay.includes(kw);
  });

  // เรียงให้คนที่อยู่ตำบลเดียวกันหรือยังไม่ระบุตำบลอยู่ด้านบนสุด (กรณีบัญชีตำบลล็อกอิน)
  if (access.lockedSubId) {
    list = [...list].sort((a, b) => {
      const rank = (x) => String(x.subdistrict_id) === String(access.lockedSubId) ? 0 : (!x.subdistrict_id ? 1 : 2);
      return rank(a) - rank(b) || (a.full_name || '').localeCompare(b.full_name || '', 'th');
    });
  }

  const curVal = document.getElementById('staff_selected_id')?.value || sel.value || '';
  const hintSuffix = showFull ? '' : ' · แสดงเฉพาะชื่อ (PDPA)';
  sel.innerHTML = `<option value="">— เลือกรายชื่อบุคลากร (${list.length} คน${hintSuffix}) เพื่อดึงข้อมูลอัตโนมัติ —</option>` +
    list.map(s => {
      const subObj = allSubdistricts.find(x => x.subdistrict_id === s.subdistrict_id);
      const subTag = subObj ? ` · ${subObj.subdistrict_name}` : '';
      const repTag = s.gemini_ent_updated_at ? ' ✓ รายงานแล้ว' : ' • รอรายงาน';
      const dispName = showFull ? (s.full_name || '-') : formatFirstNameOnly(s.full_name);
      return `<option value="${s.staff_id}">${dispName} — ${s.position || 'บุคลากร'}${subTag}${repTag}</option>`;
    }).join('');

  if (curVal && list.some(s => String(s.staff_id) === String(curVal))) {
    sel.value = curVal;
  }
}

function applyStaffRecordToForm(staff) {
  if (!staff) return;
  const nameEl = document.getElementById('staff_full_name');
  const posEl = document.getElementById('staff_position');
  const catEl = document.getElementById('staff_category');
  const subEl = document.getElementById('staff_subdistrict_id');
  const doleEl = document.getElementById('staff_dole_ld_status');
  const consEl = document.getElementById('staff_dole_consent_status');
  const aipEl = document.getElementById('staff_aipass_status');
  const gemEl = document.getElementById('staff_gemini_status');
  const scoreEl = document.getElementById('staff_aipass_score');
  const lessEl = document.getElementById('staff_aipass_lessons');
  const certsEl = document.getElementById('staff_aipass_certs');
  const coursesEl = document.getElementById('staff_aipass_courses');

  if (nameEl) nameEl.value = canViewPersonalNames() ? (staff.full_name || '') : formatFirstNameOnly(staff.full_name);
  if (posEl) posEl.value = staff.position || '';
  if (catEl && staff.staff_category) catEl.value = staff.staff_category;

  const access = getUserAccessScope();
  if (subEl && !access.lockedSubId && staff.subdistrict_id) {
    subEl.value = staff.subdistrict_id;
  }

  // หากเคยรายงานแล้ว ดึงค่าสะสมล่าสุด (คะแนน/ใบรับรอง/คอร์สรวม/บทเรียน/สถานะ) มาแสดงให้อัปเดตต่อได้ทันที
  const hasPrevData = !!(staff.gemini_ent_updated_at || staff.aipass_registered || Number(staff.aipass_score || 0) > 0 || Number(staff.aipass_lessons || 0) > 0 || Number(staff.aipass_courses || 0) > 0);
  if (hasPrevData) {
    const effDole = getEffectiveDoleStatus(staff, 'staff');
    const effCons = getEffectiveDoleConsent(staff, 'staff');
    const effAip = getEffectiveAipassStatus(staff);
    const effGem = getEffectiveGeminiStatus(staff, 'staff');
    if (doleEl && Array.from(doleEl.options).some(o => o.value === effDole)) doleEl.value = effDole;
    if (consEl && Array.from(consEl.options).some(o => o.value === effCons)) consEl.value = effCons;
    if (aipEl && Array.from(aipEl.options).some(o => o.value === effAip)) aipEl.value = effAip;
    if (gemEl && Array.from(gemEl.options).some(o => o.value === effGem)) gemEl.value = effGem;
    if (scoreEl) scoreEl.value = Number(staff.aipass_score || 0);
    if (lessEl) lessEl.value = Number(staff.aipass_lessons || 0);
    if (certsEl) certsEl.value = Number(staff.aipass_certs || 0);
    if (coursesEl) coursesEl.value = Number(staff.aipass_courses || 0);
  }
  evaluateDualTrackForm('staff');
}

function onSelectStaffRoster() {
  const sel = document.getElementById('staff-roster-select');
  const staffId = sel ? sel.value : '';
  const selIdEl = document.getElementById('staff_selected_id');
  if (selIdEl) selIdEl.value = staffId;

  const staff = staffRosterCache.find(s => String(s.staff_id) === String(staffId));
  if (!staff) {
    staffCompletedCourseIds = new Set();
    renderMultiCourseList('staff');
    return;
  }
  applyStaffRecordToForm(staff);
  loadStaffCompletedCourses(staff.staff_id);
}

// ======================== SMART VALIDATION & DUAL-TRACK FORM LOGIC ========================
function onStudentDoleChange() {
  const doleEl = document.getElementById('student_dole_ld_status');
  const aipassEl = document.getElementById('student_aipass_status');
  if (doleEl) doleEl.dataset.autoSwitchedForeign = '';
  if (doleEl && aipassEl && doleEl.value === 'registered_gcode_foreign') {
    aipassEl.value = 'foreign_ineligible';
  }
  evaluateDualTrackForm('student');
}

function evaluateDualTrackForm(prefix) {
  const formEl = document.getElementById(`${prefix}ReportForm`);
  const doleEl = document.getElementById(`${prefix}_dole_ld_status`);
  const doleWrap = document.getElementById(`${prefix}-dole-wrap`);
  const doleLockBadge = document.getElementById(`${prefix}-dole-lock-badge`);
  const consentWrap = document.getElementById(`${prefix}-consent-wrap`);
  const consentEl = document.getElementById(`${prefix}_dole_consent_status`);
  const missingBox = document.getElementById(`${prefix}-missing-consent-box`);
  const missingWarn = document.getElementById(`${prefix}-missing-consent-warn`);
  const aipassEl = document.getElementById(`${prefix}_aipass_status`);
  const gemEl = document.getElementById(`${prefix}_gemini_status`);
  const gemLockBadge = document.getElementById(`${prefix}-gemini-lock-badge`);
  const alertWaitAipass = document.getElementById(`${prefix}-alert-wait-aipass`);
  const alertNoAipass = document.getElementById(`${prefix}-alert-no-aipass`);
  const alertUnder15 = document.getElementById(`${prefix}-alert-under15`);
  const alertForeign = document.getElementById(`${prefix}-alert-foreign`);
  const scoreEl = document.getElementById(`${prefix}_aipass_score`);
  const lessonsEl = document.getElementById(`${prefix}_aipass_lessons`);
  const scoreLockNote = document.getElementById(`${prefix}-score-lock-note`);
  const courseSection = document.getElementById(`${prefix}-course-section`);
  const certUploadBox = document.getElementById(`${prefix}-cert-upload-box`);
  const usageWrap = document.getElementById(`${prefix}-usage-wrap`);
  const usageChoiceEl = document.getElementById(`${prefix}_usage_choice`);
  const usageCustomEl = document.getElementById(`${prefix}_usage_custom`);
  const futureWrap = document.getElementById(`${prefix}-future-wrap`);
  const alertConflict = document.getElementById(`${prefix}-alert-conflict`);
  const alertConflictMsg = document.getElementById(`${prefix}-alert-conflict-msg`);
  const alertAipassMismatch = document.getElementById(`${prefix}-alert-aipass-mismatch`);
  const alert1000 = document.getElementById(`${prefix}-alert-1000`);
  const alertReady1000 = document.getElementById(`${prefix}-alert-ready1000`);
  const remainingEl = document.getElementById(`${prefix}-score-remaining`);
  const prevTip = document.getElementById(`${prefix}-dole-prev-tip`);
  const guideBox = document.getElementById(`${prefix}-dole-guide`);
  const issuesBox = document.getElementById(`${prefix}-issues-box`);
  const submitBlockNote = document.getElementById(`${prefix}-submit-block-note`);
  const submitBtn = document.getElementById(`${prefix}-submit-btn`);

  if (!doleEl || !consentEl || !aipassEl || !gemEl) {
    return { hasConflict: false, shouldBlockSubmit: false, score1000Alert: false, isWaitingAipass: false, isNotRegAipass: false, isNoAipassAccount: false };
  }

  const aipass = aipassEl.value;
  const isWaitingAipass = aipass === 'via_dole_ld';
  const isNotRegAipass = aipass === 'not_registered';
  const isUnder15Aipass = prefix === 'student' && aipass === 'under_15';
  const isForeignAipass = prefix === 'student' && aipass === 'foreign_ineligible';
  const isNoAipassAccount = isWaitingAipass || isNotRegAipass || isUnder15Aipass || isForeignAipass;

  // เชื่อมโยง 2 ทิศทาง (เฉพาะนักศึกษา): หากข้อ 2 = คนต่างด้าว -> ล็อกตัวเลือก ThaID ในข้อ 1, สลับเป็น G-Code อัตโนมัติ และซ่อนข้อ 1.1
  if (prefix === 'student') {
    const thaidOpts = Array.from(doleEl.options).filter(o => ['registered_new', 'registered_previously'].includes(o.value));
    if (isForeignAipass) {
      if (['registered_new', 'registered_previously'].includes(doleEl.value)) {
        doleEl.dataset.prevNonForeignVal = doleEl.value;
        doleEl.dataset.autoSwitchedForeign = '1';
        doleEl.value = 'registered_gcode_foreign';
      }
      thaidOpts.forEach(o => { o.disabled = true; });
      if (doleLockBadge) doleLockBadge.classList.remove('hidden');
    } else {
      thaidOpts.forEach(o => { o.disabled = false; });
      if (doleEl.dataset.autoSwitchedForeign === '1' && doleEl.value === 'registered_gcode_foreign') {
        doleEl.value = doleEl.dataset.prevNonForeignVal || 'registered_new';
        doleEl.dataset.autoSwitchedForeign = '';
      }
      if (doleLockBadge) doleLockBadge.classList.add('hidden');
    }
  }

  const dole = doleEl.value;
  const hideConsent = isForeignAipass || ['not_registered', 'under_15', 'registered_previously', 'registered_gcode_foreign'].includes(dole);
  if (consentWrap) consentWrap.classList.toggle('hidden', hideConsent);
  if (consentEl) consentEl.disabled = hideConsent;
  if (doleWrap) doleWrap.classList.toggle('lg:col-span-2', hideConsent);

  const consent = hideConsent ? 'NOT_APPLICABLE' : consentEl.value;

  // Logic 0 (LOCK Q3, SCORE, LESSONS, COURSES & USAGE WHEN Q2 = via_dole_ld OR not_registered OR student under_15 / foreign_ineligible)
  if (isNoAipassAccount) {
    if (gemEl.value && !['waiting_aipass_account', 'no_aipass_account', 'under_15_ineligible', 'foreign_ineligible'].includes(gemEl.value)) {
      gemEl.dataset.prevVal = gemEl.value;
    }
    gemEl.value = isWaitingAipass
      ? 'waiting_aipass_account'
      : (isForeignAipass ? 'foreign_ineligible' : (isUnder15Aipass ? 'under_15_ineligible' : 'no_aipass_account'));
    gemEl.disabled = true;

    if (gemLockBadge) {
      gemLockBadge.classList.remove('hidden');
      if (isWaitingAipass) {
        gemLockBadge.textContent = '🔒 รอเปิดบัญชี Ai Pass';
        gemLockBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#E0EEFF] text-[#265A94] border border-[#BDD8FA]';
      } else if (isForeignAipass) {
        gemLockBadge.textContent = '🔒 คนต่างด้าว (ไม่เข้าเกณฑ์)';
        gemLockBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F1F5F9] text-[#475569] border border-[#CBD5E1]';
      } else if (isUnder15Aipass) {
        gemLockBadge.textContent = '🔒 อายุต่ำกว่า 15 ปี (ไม่เข้าเกณฑ์)';
        gemLockBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F1F5F9] text-[#475569] border border-[#CBD5E1]';
      } else {
        gemLockBadge.textContent = '🔒 ยังไม่สมัคร Ai Pass';
        gemLockBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FEE2E2] text-[#B91C1C] border border-[#FCA5A5]';
      }
    }

    if (alertWaitAipass) alertWaitAipass.classList.toggle('hidden', !isWaitingAipass);
    if (alertNoAipass) alertNoAipass.classList.toggle('hidden', !isNotRegAipass);
    if (alertUnder15) alertUnder15.classList.toggle('hidden', !isUnder15Aipass);
    if (alertForeign) alertForeign.classList.toggle('hidden', !isForeignAipass);

    // ล็อกคะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์
    const certsEl = document.getElementById(`${prefix}_aipass_certs`);
    const coursesEl = document.getElementById(`${prefix}_aipass_courses`);
    if (scoreEl) { scoreEl.value = 0; scoreEl.disabled = true; }
    if (certsEl) { certsEl.value = 0; certsEl.disabled = true; }
    if (coursesEl) { coursesEl.value = 0; coursesEl.disabled = true; }
    if (lessonsEl) { lessonsEl.value = 0; lessonsEl.disabled = true; }
    if (scoreLockNote) {
      scoreLockNote.classList.remove('hidden');
      if (isWaitingAipass) {
        scoreLockNote.className = '-mt-3 text-[11px] text-[#2563EB] bg-[#EFF6FF] border border-[#BFDBFE] px-3 py-1.5 rounded-xl';
        scoreLockNote.textContent = '🔒 ล็อกช่องคะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์ เนื่องจากอยู่ระหว่างรอเปิดบัญชี TH AI Passport (ระบบจะบันทึกเฉพาะสถานะการสมัครให้อัตโนมัติ)';
      } else if (isForeignAipass) {
        scoreLockNote.className = '-mt-3 text-[11px] text-[#475569] bg-[#F8FAFC] border border-[#CBD5E1] px-3 py-1.5 rounded-xl';
        scoreLockNote.textContent = '🔒 ล็อกช่องคะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์ เนื่องจากนักศึกษาเป็นคนต่างด้าว/ไม่มีสัญชาติไทย ไม่เข้าเกณฑ์รับสิทธิ์ TH AI Passport และ Google Gemini (ระบบจะบันทึกเฉพาะสถานะให้อัตโนมัติ)';
      } else if (isUnder15Aipass) {
        scoreLockNote.className = '-mt-3 text-[11px] text-[#475569] bg-[#F8FAFC] border border-[#CBD5E1] px-3 py-1.5 rounded-xl';
        scoreLockNote.textContent = '🔒 ล็อกช่องคะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์ เนื่องจากผู้เรียนอายุต่ำกว่า 15 ปี ไม่เข้าเกณฑ์การสมัคร TH AI Passport (ระบบจะบันทึกเฉพาะสถานะให้อัตโนมัติ)';
      } else {
        scoreLockNote.className = '-mt-3 text-[11px] text-[#9A3412] bg-[#FFF2EE] border border-[#F8C4B4] px-3 py-1.5 rounded-xl';
        scoreLockNote.textContent = '🔒 ล็อกช่องคะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์ เนื่องจากยังไม่ได้สมัคร TH AI Passport (ระบบจะบันทึกเฉพาะสถานะการสมัครให้อัตโนมัติ)';
      }
    }
    if (courseSection) courseSection.classList.add('hidden');
    if (certUploadBox) certUploadBox.classList.add('hidden');

    if (usageWrap) usageWrap.classList.add('hidden');
    if (usageChoiceEl) { usageChoiceEl.disabled = true; usageChoiceEl.required = false; }
    if (usageCustomEl) { usageCustomEl.value = ''; usageCustomEl.disabled = true; }
    if (futureWrap) futureWrap.classList.add('sm:col-span-2');
  } else {
    gemEl.disabled = false;
    if (['waiting_aipass_account', 'no_aipass_account', 'under_15_ineligible', 'foreign_ineligible'].includes(gemEl.value)) {
      gemEl.value = gemEl.dataset.prevVal || 'not_registered';
    }
    if (gemLockBadge) gemLockBadge.classList.add('hidden');
    if (alertWaitAipass) alertWaitAipass.classList.add('hidden');
    if (alertNoAipass) alertNoAipass.classList.add('hidden');
    if (alertUnder15) alertUnder15.classList.add('hidden');
    if (alertForeign) alertForeign.classList.add('hidden');

    const certsElU = document.getElementById(`${prefix}_aipass_certs`);
    const coursesElU = document.getElementById(`${prefix}_aipass_courses`);
    if (scoreEl) scoreEl.disabled = false;
    if (certsElU) certsElU.disabled = false;
    if (coursesElU) coursesElU.disabled = false;
    if (lessonsEl) lessonsEl.disabled = false;
    if (scoreLockNote) scoreLockNote.classList.add('hidden');
    if (courseSection) courseSection.classList.remove('hidden');
    const regOnlyEl = document.getElementById(`${prefix}_reg_only`);
    if (regOnlyEl && !regOnlyEl.checked) updateCertUploadVisibility(prefix);

    if (usageWrap) usageWrap.classList.remove('hidden');
    if (usageChoiceEl) { usageChoiceEl.disabled = false; usageChoiceEl.required = true; }
    if (usageCustomEl) usageCustomEl.disabled = false;
    if (futureWrap) futureWrap.classList.remove('sm:col-span-2');
  }

  const gem = isWaitingAipass
    ? 'waiting_aipass_account'
    : (isForeignAipass ? 'foreign_ineligible' : (isUnder15Aipass ? 'under_15_ineligible' : (isNotRegAipass ? 'not_registered' : gemEl.value)));
  const score = isNoAipassAccount ? 0 : (parseInt(scoreEl?.value) || 0);

  // แสดง Checkbox ย่อยข้อ 1-4 เมื่อเลือกยินยอมไม่ครบทั้ง 4 ข้อ พร้อมตรวจว่าติ๊กอย่างน้อย 1 ข้อหรือยัง
  const isPartialConsent = !hideConsent && consent === 'consented_partial';
  if (missingBox) missingBox.classList.toggle('hidden', !isPartialConsent);

  const checkedMissing = formEl
    ? Array.from(formEl.querySelectorAll('input[name="missing_consent"]:checked')).map(el => el.value)
    : [];
  const missingConsentEmpty = isPartialConsent && checkedMissing.length === 0;
  if (missingWarn) missingWarn.classList.toggle('hidden', !missingConsentEmpty);

  // Logic 1 (HARD BLOCK): ข้อมูลขัดแย้งกันระหว่างข้อ 1 / 1.1 กับข้อ 2 / 3
  const skippedConflict = (!hideConsent && consent === 'skipped') && (aipass === 'via_dole_ld' || (!isNoAipassAccount && gem === 'pending_activation'));
  const notRegDoleConflict = (dole === 'not_registered' || dole === 'under_15') && aipass === 'via_dole_ld';
  const foreignDoleConflict = (dole === 'registered_gcode_foreign') && ['registered', 'via_dole_ld'].includes(aipass);
  const foreignThaidConflict = isForeignAipass && ['registered_new', 'registered_previously'].includes(dole);
  const missingConsent2Conflict = isPartialConsent && checkedMissing.includes('2') && aipass === 'via_dole_ld';
  const hasConflict = skippedConflict || notRegDoleConflict || foreignDoleConflict || foreignThaidConflict || missingConsent2Conflict;

  let conflictMsg = '';
  if (foreignThaidConflict) {
    conflictMsg = 'ข้อ 2 ระบุว่า <strong>เป็นคนต่างด้าว / ไม่มีสัญชาติไทย</strong> จึงไม่สามารถสมัคร DOLE LD ผ่านแอป <strong>ThaID</strong> และไม่สามารถเลือกข้อ 1.1 ได้ กรุณาเลือกข้อ 1 เป็น <strong>"มีชื่อในระบบ DOLE LD ผ่านสถานศึกษา / รหัส G-Code"</strong> หรือ <strong>"ยังไม่ได้สมัคร DOLE LD"</strong>';
  } else if (foreignDoleConflict) {
    conflictMsg = 'ข้อ 1 ระบุว่า <strong>เป็นคนต่างด้าว / ไม่มีสัญชาติไทย (รหัส G-Code)</strong> ซึ่งโครงการ TH AI Passport จำกัดเฉพาะผู้มี<strong>สัญชาติไทยและอายุ 15 ปีขึ้นไป</strong>เท่านั้น กรุณาปรับข้อ 2 เป็น <strong>"คนต่างด้าว / ไม่มีสัญชาติไทย (ไม่เข้าเกณฑ์การสมัคร)"</strong>';
  } else if (notRegDoleConflict) {
    conflictMsg = 'ข้อ 1 ระบุว่า <strong>ยังไม่ได้สมัคร DOLE LD / ยังไม่เข้าเกณฑ์</strong> จึงไม่สามารถเลือกข้อ 2 เป็น <strong>"ยินยอมสมัครผ่าน DOLE LD แล้ว (รอเปิดบัญชี)"</strong> ได้ กรุณาปรับข้อ 1 หรือข้อ 2 ให้ตรงกับสถานะจริง';
  } else if (missingConsent2Conflict) {
    conflictMsg = 'ข้อ 1.1 ระบุว่า <strong>ยังไม่ได้กดยินยอมข้อ 2 (สมัคร TH AI Passport)</strong> จึงไม่สามารถเลือกข้อ 2 เป็น <strong>"ยินยอมสมัครผ่าน DOLE LD แล้ว (รอเปิดบัญชี)"</strong> ได้ กรุณาแก้ไขให้สอดคล้องกัน';
  } else if (skippedConflict) {
    conflictMsg = 'การกดปุ่ม <strong>"ข้ามขั้นตอนนี้"</strong> จะไม่ส่งรายชื่อไปเปิดบัญชี TH AI Passport กรุณาล็อกอิน DOLE LD ใหม่เพื่อกดยินยอมครบ 4 ข้อ หรือปรับตัวเลือกข้อ 2 / ข้อ 3 ให้ตรงกับสถานะจริง';
  }
  if (alertConflictMsg && conflictMsg) alertConflictMsg.innerHTML = conflictMsg;
  if (alertConflict) alertConflict.classList.toggle('hidden', !hasConflict);

  // Logic 1B (CONSISTENCY WARNING - Fail-safe): ข้อ 2 ยังไม่ได้สมัคร AiPASS แต่ข้อ 3 ระบุว่ารับสิทธิ์/กำลังเก็บคะแนนแล้ว
  const hasAipassMismatch = !isNoAipassAccount && aipass === 'not_registered' && ['collecting_points', 'pending_activation', 'active'].includes(gem);
  if (alertAipassMismatch) alertAipassMismatch.classList.toggle('hidden', !hasAipassMismatch);

  // ปิดปุ่มบันทึกข้อมูลทันทีหากมีการแจ้งเตือนตรวจสอบความสอดคล้อง ข้อมูลขัดแย้ง หรือต้องแก้ไข
  const shouldBlockSubmit = hasConflict || hasAipassMismatch || missingConsentEmpty;
  if (submitBtn) submitBtn.disabled = shouldBlockSubmit;
  if (submitBlockNote) {
    submitBlockNote.classList.toggle('hidden', !shouldBlockSubmit);
    if (shouldBlockSubmit) {
      submitBlockNote.textContent = missingConsentEmpty && !hasConflict && !hasAipassMismatch
        ? '⛔ ปุ่มบันทึกข้อมูลถูกปิดใช้งานชั่วคราว กรุณาติ๊กระบุข้อที่ยังไม่ได้กดยินยอมบน DOLE LD อย่างน้อย 1 ข้อก่อนบันทึก'
        : '⛔ ปุ่มบันทึกข้อมูลถูกปิดใช้งานชั่วคราว กรุณาตรวจสอบความสอดคล้องและแก้ไขข้อมูลตามคำแจ้งเตือนด้านบนให้ถูกต้องก่อนบันทึก';
    }
  }

  // Logic 2 (ACCURATE 1,000-POINT TRACKING สำหรับบุคลากรและนักศึกษา — เฉพาะเมื่อเปิดบัญชี Ai Pass แล้ว)
  const score1000Alert = !isNoAipassAccount && aipass === 'registered' && gem === 'collecting_points' && score >= 1000;
  const showCollectingGuide = !isNoAipassAccount && aipass === 'registered' && gem === 'collecting_points' && score < 1000;
  if (alert1000) alert1000.classList.toggle('hidden', !showCollectingGuide);
  if (alertReady1000) alertReady1000.classList.toggle('hidden', !score1000Alert);

  if (remainingEl) {
    if (showCollectingGuide && score > 0) {
      remainingEl.textContent = `คะแนนปัจจุบัน ${score.toLocaleString()} คะแนน · ขาดอีก ${(1000 - score).toLocaleString()} คะแนน จะครบเกณฑ์ 1,000 คะแนนเพื่อกดรับสิทธิ์`;
      remainingEl.classList.remove('hidden');
    } else {
      remainingEl.classList.add('hidden');
    }
  }

  // คำแนะนำสำหรับผู้สมัครเดิมก่อนหน้านี้
  if (prevTip) prevTip.classList.toggle('hidden', dole !== 'registered_previously');

  // คำแนะนำวิธีสมัคร DOLE LD เมื่อยังไม่สมัครหรือกดข้าม
  const showGuide = (dole === 'not_registered' && !isForeignAipass) || (!(isUnder15Aipass || isForeignAipass) && (consent === 'skipped' || consent === 'consented_partial'));
  if (guideBox) guideBox.classList.toggle('hidden', !showGuide);

  // Logic 3 (SMART VISIBILITY ข้อ 4): ซ่อนข้อ 4 อัตโนมัติเมื่อดำเนินการครบสมบูรณ์แล้ว
  const isAllComplete = (aipass === 'registered' && gem === 'active' && (hideConsent || consent === 'consented_all_4'));
  if (issuesBox) issuesBox.classList.toggle('hidden', isAllComplete);

  lucide.createIcons();
  return { hasConflict, conflictMsg, score1000Alert, hasAipassMismatch, missingConsentEmpty, shouldBlockSubmit, isWaitingAipass, isNotRegAipass, isNoAipassAccount };
}

function autoUpgradeGroupGeminiStatus(prefix) {
  const gemEl = document.getElementById(`${prefix}_gemini_status`);
  if (gemEl) {
    gemEl.value = 'pending_activation';
    evaluateDualTrackForm(prefix);
  }
}

function autoFixAipassRegistered(prefix) {
  const aipassEl = document.getElementById(`${prefix}_aipass_status`);
  if (aipassEl) {
    aipassEl.value = 'registered';
    evaluateDualTrackForm(prefix);
  }
}

function syncPublicOccupationOtherField(focusIfOther = false) {
  const form = document.getElementById('publicReportForm') || document;
  const sel = form.querySelector('select[name="occupation_type"], .occupation-select');
  const otherInp = form.querySelector('input[name="occupation_other"]');
  if (!sel || !otherInp) return false;

  if (!sel.dataset.occOtherBound) {
    sel.addEventListener('change', () => syncPublicOccupationOtherField(true));
    sel.dataset.occOtherBound = '1';
  }

  const val = String(sel.value || '').trim();
  const isOther = /อื่น/i.test(val);

  if (isOther) {
    otherInp.disabled = false;
    otherInp.readOnly = false;
    otherInp.required = true;
    otherInp.classList.remove('bg-[#F3F4F6]', 'text-gray-400', 'cursor-not-allowed', 'opacity-60');
    otherInp.placeholder = 'โปรดระบุอาชีพของคุณ...';
    if (focusIfOther) otherInp.focus();
  } else {
    otherInp.value = '';
    otherInp.disabled = true;
    otherInp.readOnly = true;
    otherInp.required = false;
    otherInp.classList.add('bg-[#F3F4F6]', 'text-gray-400', 'cursor-not-allowed', 'opacity-60');
    otherInp.placeholder = 'กรอกได้เฉพาะกรณีเลือกอาชีพ "อื่นๆ"';
  }
  return isOther;
}

function evaluatePublicTrackForm() {
  syncPublicOccupationOtherField(false);
  const aipassEl = document.getElementById('public_aipass_status');
  const gemEl = document.getElementById('public_gemini_status');
  const gemLockBadge = document.getElementById('public-gemini-lock-badge');
  const alertNoAipass = document.getElementById('public-alert-no-aipass');
  const alertUnverified = document.getElementById('public-alert-unverified');
  const scoreEl = document.getElementById('public_aipass_score');
  const lessonsEl = document.getElementById('public_aipass_lessons');
  const scoreLockNote = document.getElementById('public-score-lock-note');
  const courseSection = document.getElementById('public-course-section');
  const certUploadBox = document.getElementById('public-cert-upload-box');
  const usageWrap = document.getElementById('public-usage-wrap');
  const usageChoiceEl = document.getElementById('public_usage_choice');
  const usageCustomEl = document.getElementById('public_usage_custom');
  const futureWrap = document.getElementById('public-future-wrap');
  const alertCollecting = document.getElementById('public-alert-collecting');
  const remainingEl = document.getElementById('public-score-remaining');
  const alert1000 = document.getElementById('public-alert-score1000');
  const guideBox = document.getElementById('public-ai-guide');
  const issuesBox = document.getElementById('public-issues-box');

  if (!aipassEl || !gemEl) return { score1000Alert: false, isNoAipassAccount: false };

  const aipass = aipassEl.value;
  const isNotRegAipass = aipass === 'not_registered';
  const isUnverifiedAipass = aipass === 'account_unverified';
  const isNoAipassAccount = isNotRegAipass || isUnverifiedAipass;

  // ล็อกข้อ 2 คะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์ เมื่อยังไม่ได้ยืนยันตัวตน/ยังไม่เริ่มเรียน
  if (isNoAipassAccount) {
    if (gemEl.value && !['no_aipass_account', 'unverified_aipass_account'].includes(gemEl.value)) {
      gemEl.dataset.prevVal = gemEl.value;
    }
    gemEl.value = 'unverified_aipass_account';
    gemEl.disabled = true;

    if (gemLockBadge) {
      gemLockBadge.classList.remove('hidden');
      gemLockBadge.textContent = '🔒 รอยืนยันตัวตน / ยังไม่เริ่มเรียน';
      gemLockBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#E0EEFF] text-[#265A94] border border-[#BDD8FA]';
    }

    if (alertNoAipass) alertNoAipass.classList.add('hidden');
    if (alertUnverified) alertUnverified.classList.toggle('hidden', !isUnverifiedAipass);

    const pCertsEl = document.getElementById('public_aipass_certs');
    const pCoursesEl = document.getElementById('public_aipass_courses');
    if (scoreEl) { scoreEl.value = 0; scoreEl.disabled = true; }
    if (pCertsEl) { pCertsEl.value = 0; pCertsEl.disabled = true; }
    if (pCoursesEl) { pCoursesEl.value = 0; pCoursesEl.disabled = true; }
    if (lessonsEl) { lessonsEl.value = 0; lessonsEl.disabled = true; }
    if (scoreLockNote) {
      scoreLockNote.classList.remove('hidden');
      if (isNotRegAipass) {
        scoreLockNote.className = 'text-[11px] text-[#9A3412] bg-[#FFF2EE] border border-[#F8C4B4] px-3 py-1.5 rounded-xl';
        scoreLockNote.textContent = '🔒 ล็อกช่องคะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์ เนื่องจากยังไม่ได้สมัคร TH AI Passport (ระบบจะบันทึกเฉพาะสถานะการสมัครให้อัตโนมัติ)';
      } else {
        scoreLockNote.className = 'text-[11px] text-[#2563EB] bg-[#EFF6FF] border border-[#BFDBFE] px-3 py-1.5 rounded-xl';
        scoreLockNote.textContent = '🔒 ล็อกช่องคะแนน บทเรียน หลักสูตร และการนำไปใช้ประโยชน์ เนื่องจากยังไม่ได้ยืนยันตัวตน / ยังไม่เริ่มเรียนบน TH AI Passport (ระบบจะบันทึกเฉพาะสถานะการสมัครให้อัตโนมัติ)';
      }
    }
    if (courseSection) courseSection.classList.add('hidden');
    if (certUploadBox) certUploadBox.classList.add('hidden');

    if (usageWrap) usageWrap.classList.add('hidden');
    if (usageChoiceEl) { usageChoiceEl.disabled = true; usageChoiceEl.required = false; }
    if (usageCustomEl) { usageCustomEl.value = ''; usageCustomEl.disabled = true; }
    if (futureWrap) futureWrap.classList.add('sm:col-span-2');
  } else {
    gemEl.disabled = false;
    if (['no_aipass_account', 'unverified_aipass_account'].includes(gemEl.value)) {
      gemEl.value = gemEl.dataset.prevVal || 'not_registered';
    }
    if (gemLockBadge) gemLockBadge.classList.add('hidden');
    if (alertNoAipass) alertNoAipass.classList.add('hidden');
    if (alertUnverified) alertUnverified.classList.add('hidden');

    const pCertsElU = document.getElementById('public_aipass_certs');
    const pCoursesElU = document.getElementById('public_aipass_courses');
    if (scoreEl) scoreEl.disabled = false;
    if (pCertsElU) pCertsElU.disabled = false;
    if (pCoursesElU) pCoursesElU.disabled = false;
    if (lessonsEl) lessonsEl.disabled = false;
    if (scoreLockNote) scoreLockNote.classList.add('hidden');
    if (courseSection) courseSection.classList.remove('hidden');
    const regOnlyEl = document.getElementById('public_reg_only');
    if (regOnlyEl && !regOnlyEl.checked) updateCertUploadVisibility('public');

    if (usageWrap) usageWrap.classList.remove('hidden');
    if (usageChoiceEl) { usageChoiceEl.disabled = false; usageChoiceEl.required = true; }
    if (usageCustomEl) usageCustomEl.disabled = false;
    if (futureWrap) futureWrap.classList.remove('sm:col-span-2');
  }

  const gem = isNoAipassAccount ? 'not_registered' : gemEl.value;
  const score = isNoAipassAccount ? 0 : (parseInt(scoreEl?.value) || 0);

  // Smart Alert สำหรับประชาชน: เฉพาะเมื่อยืนยันตัวตน Ai Pass แล้ว
  const score1000Alert = !isNoAipassAccount && score >= 1000 && gem === 'collecting_points';
  const showCollectingGuide = !isNoAipassAccount && score < 1000 && gem === 'collecting_points';
  if (alert1000) alert1000.classList.toggle('hidden', !score1000Alert);
  if (alertCollecting) alertCollecting.classList.toggle('hidden', !showCollectingGuide);

  if (remainingEl) {
    if (showCollectingGuide && score > 0) {
      remainingEl.textContent = `คะแนนปัจจุบัน ${score.toLocaleString()} คะแนน · ขาดอีก ${(1000 - score).toLocaleString()} คะแนน จะครบเกณฑ์ 1,000 คะแนนเพื่อกดรับสิทธิ์`;
      remainingEl.classList.remove('hidden');
    } else {
      remainingEl.classList.add('hidden');
    }
  }

  // แสดงคู่มือเมื่อยังไม่สมัครหรือยังไม่รับสิทธิ์
  const needGuide = aipass !== 'registered' || gem === 'not_registered' || gem === 'collecting_points';
  if (guideBox) guideBox.classList.toggle('hidden', !needGuide);

  // ซ่อนข้อ 4 อัตโนมัติเมื่อดำเนินการสมบูรณ์แล้ว (ยืนยันตัวตนแล้ว + เข้าใช้งาน Gemini แล้ว)
  const isComplete = aipass === 'registered' && gem === 'active';
  if (issuesBox) issuesBox.classList.toggle('hidden', isComplete);

  lucide.createIcons();
  return { score1000Alert, isNoAipassAccount, isNotRegAipass, isUnverifiedAipass };
}

function autoUpgradePublicGeminiStatus() {
  const gemEl = document.getElementById('public_gemini_status');
  if (gemEl) {
    gemEl.value = 'pending_activation';
    evaluatePublicTrackForm();
  }
}

function openDoleConsentInfoModal() {
  Swal.fire({
    title: 'รายละเอียดการยินยอม 4 ข้อบน DOLE LD',
    width: 640,
    customClass: {
      title: 'text-xl sm:text-2xl font-bold text-[#2C5C4E]'
    },
    html: `
      <div class="text-left text-xs space-y-3 leading-relaxed text-[#2F3633]">
        <p class="p-3 rounded-xl bg-[#EBF4F0] text-[#2C5C4E] font-medium">
          เมื่อผู้ใช้งาน (ใหม่) สมัครเข้าใช้งานระบบ <a href="https://learnerdata.dole.go.th" target="_blank" class="underline font-bold">learnerdata.dole.go.th</a> ด้วยแอป <strong>ThaID</strong> และบันทึกข้อมูลเรียบร้อยแล้ว
        </p>
        <ol class="space-y-2 list-none pl-0">
          <li class="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
            <strong class="text-[#2C5C4E]">☑ ข้อที่ 1:</strong> ข้าพเจ้าได้อ่านและรับทราบประกาศความเป็นส่วนตัว (PDPA) ของกรมส่งเสริมการเรียนรู้แล้ว
          </li>
          <li class="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
            <strong class="text-[#2C5C4E]">☑ ข้อที่ 2:</strong> ข้าพเจ้ายินยอมให้ สกร. เปิดเผยชื่อ-นามสกุล อีเมล และสถานศึกษาหรือหน่วยงานของข้าพเจ้า แก่ สดช. เพื่อสมัคร <strong>TH AI Passport (AiPASS)</strong>
          </li>
          <li class="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
            <strong class="text-[#2C5C4E]">☑ ข้อที่ 3:</strong> ข้าพเจ้ายินยอมให้ สกร. และ สดช. เปิดเผยข้อมูลดังกล่าวแก่ Google เพื่อสร้างบัญชีและจัดสรรสิทธิ์ใช้งาน <strong>Google Gemini Enterprise Education</strong> ทั้งนี้ ข้าพเจ้ารับทราบว่าข้อมูลอาจถูกส่งหรือโอนไปจัดเก็บหรือประมวลผลในต่างประเทศ
          </li>
          <li class="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
            <strong class="text-[#2C5C4E]">☑ ข้อที่ 4:</strong> ข้าพเจ้ารับรองว่าอีเมลที่กรอกเป็นอีเมลของข้าพเจ้าเอง และข้อมูลที่กรอกถูกต้องและเป็นความจริง
          </li>
        </ol>
        <p class="text-[11px] text-[#B55941] bg-[#FDF0EC] p-2.5 rounded-xl border border-[#F5DCD3]">
          <strong>หมายเหตุสำคัญ:</strong> ห้ามกดปุ่ม "ข้ามขั้นตอนนี้" เพราะจะทำให้ระบบไม่ส่งรายชื่อไปเปิดบัญชี TH AI Passport ทั้งนี้ <strong>ต้องเปิดบัญชีเข้าใช้งานบน aipass.go.th ให้เรียบร้อยก่อน</strong> จึงจะสามารถเข้าเรียนสะสมให้ครบ <strong>1,000 คะแนน</strong> เพื่อกดเปิดสิทธิ์ใช้งาน Google Gemini Enterprise Education ได้
        </p>
      </div>
    `,
    confirmButtonText: 'เข้าใจแล้ว',
    confirmButtonColor: '#3D7A68'
  });
}

function toggleCoursePicker(prefix, isRegOnly) {
  document.getElementById(`${prefix}-course-picker-wrap`).classList.toggle('hidden', isRegOnly);
  if (isRegOnly) document.getElementById(`${prefix}-cert-upload-box`).classList.add('hidden');
  else updateCertUploadVisibility(prefix);
}

function renderMultiCourseList(prefix) {
  const container = document.getElementById(`${prefix}-course-list`);
  if (!container) return;
  const kw = (document.getElementById(`${prefix}-course-search`)?.value || '').toLowerCase().trim();
  const mode = document.getElementById(`${prefix}-course-filter`)?.value || 'all';

  const list = allCourses.filter(c => {
    if (!c.is_reportable) return false;
    if (kw && !(c.course_name || '').toLowerCase().includes(kw)) return false;
    if (mode === 'cert' && !c.has_certificate) return false;
    if (mode === 'short' && c.course_type !== 'คลิปสั้น') return false;
    return true;
  });

  const selSet = selectedCoursesMap[prefix];
  container.innerHTML = list.map(c => {
    const checked = selSet.has(c.course_id) ? 'checked' : '';
    const alreadyDone = (prefix === 'staff' && staffCompletedCourseIds.has(c.course_id));
    const certTag = c.has_certificate ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-[#EBF4F0] text-[#2C5C4E]">ใบรับรอง</span>' : '';
    const doneTag = alreadyDone ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-[#EEFAF5] text-[#1B4E3C] border border-[#BFE8D6] font-semibold">✓ บันทึกแล้ว</span>' : '';
    const cardCls = alreadyDone
      ? 'border-[#BFE8D6] bg-[#F5FCF9]'
      : 'border-[#EAE4DC] bg-white';
    return `
      <label class="course-chip-item flex items-start gap-2 p-2 rounded-xl border ${cardCls} cursor-pointer hover:border-[#3D7A68] transition">
        <input type="checkbox" ${checked} onchange="onToggleCourseItem('${prefix}', ${c.course_id}, this.checked)" class="mt-0.5 rounded accent-[#3D7A68]">
        <div class="min-w-0 flex-1">
          <p class="text-[#2F3633] leading-snug">[${c.export_course_code || c.course_order}] ${c.course_name}</p>
          <div class="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] text-[#6E7B75]"><span>${c.learning_hours} ชม.</span> ${certTag} ${doneTag}</div>
        </div>
      </label>
    `;
  }).join('');
}

function onToggleCourseItem(prefix, courseId, isChecked) {
  const selSet = selectedCoursesMap[prefix];
  if (isChecked) selSet.add(courseId); else selSet.delete(courseId);
  document.getElementById(`${prefix}-selected-count`).textContent = selSet.size;
  updateCertUploadVisibility(prefix);
}

function updateCertUploadVisibility(prefix) {
  const selSet = selectedCoursesMap[prefix];
  const hasAnyCertCourse = Array.from(selSet).some(id => {
    const c = allCourses.find(x => x.course_id === id);
    return c && c.has_certificate;
  });
  document.getElementById(`${prefix}-cert-upload-box`).classList.toggle('hidden', !hasAnyCertCourse);
}

async function uploadCertToDrive(file, folderGroup, ownerName) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const base64Data = reader.result.split(',')[1];
        const safeName = `${folderGroup}_${ownerName}_${Date.now()}_${file.name}`;
        const response = await fetch(APP_CONFIG.GAS_UPLOAD_URL, {
          method: 'POST',
          body: JSON.stringify({ fileData: base64Data, fileName: safeName, mimeType: file.type, folderGroup })
        });
        const resJson = await response.json();
        if (resJson.status === 'success') resolve(resJson.url);
        else reject(new Error(resJson.message || 'อัปโหลดไฟล์ไม่สำเร็จ'));
      } catch (err) { reject(err); }
    };
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ได้'));
    reader.readAsDataURL(file);
  });
}

async function submitMultiReport(event, groupType) {
  event.preventDefault();
  const form = event.target;
  const fd = new FormData(form);
  const isNoAipassAccount = groupType === 'public'
    ? ['not_registered', 'account_unverified'].includes(fd.get('aipass_status'))
    : (groupType === 'student'
        ? ['via_dole_ld', 'not_registered', 'under_15', 'foreign_ineligible'].includes(fd.get('aipass_status'))
        : ['via_dole_ld', 'not_registered'].includes(fd.get('aipass_status')));
  const isRegOnly = fd.get('reg_only') === 'on' || isNoAipassAccount;
  const selectedIds = isNoAipassAccount ? [] : Array.from(selectedCoursesMap[groupType]);

  // ตรวจสอบ Smart Validation ก่อนบันทึก
  if (groupType === 'staff' || groupType === 'student') {
    const check = evaluateDualTrackForm(groupType);
    if (check.shouldBlockSubmit) {
      const errHtml = check.hasConflict
        ? (check.conflictMsg || 'กรุณาตรวจสอบตัวเลือกข้อ 1, ข้อ 2 และข้อ 3 ให้สอดคล้องกัน')
        : (check.missingConsentEmpty
            ? 'กรุณาติ๊กระบุข้อที่ยังไม่ได้กดยินยอมบน DOLE LD อย่างน้อย 1 ข้อก่อนบันทึก'
            : 'กรุณาตรวจสอบความสอดคล้องข้อ 2 และข้อ 3 ให้ถูกต้องก่อนบันทึกข้อมูล');
      Swal.fire({
        icon: 'error',
        title: 'ไม่สามารถบันทึกข้อมูลได้',
        html: `<div class="text-xs text-left">${errHtml}</div>`,
        confirmButtonColor: '#E07A5F'
      });
      return;
    }
    if (check.score1000Alert) {
      const confirmRes = await Swal.fire({
        icon: 'warning',
        title: 'คะแนนถึงเกณฑ์ 1,000 คะแนนแล้ว!',
        text: 'คะแนนสะสมของคุณถึง 1,000 คะแนนแล้ว ต้องการปรับสถานะข้อ 3 เป็น "กดยืนยันรับสิทธิ์แล้ว (รอเข้าใช้งาน)" ก่อนบันทึกหรือไม่?',
        showCancelButton: true,
        confirmButtonText: 'ปรับเป็นกดยืนยันรับสิทธิ์แล้ว',
        cancelButtonText: 'บันทึกตามที่เลือกไว้',
        confirmButtonColor: '#3D7A68'
      });
      if (confirmRes.isConfirmed) {
        autoUpgradeGroupGeminiStatus(groupType);
        fd.set('gemini_ent_status', 'pending_activation');
      }
    }
  } else if (groupType === 'public') {
    const occTypeVal = String(fd.get('occupation_type') || '').trim();
    const occOtherVal = String(fd.get('occupation_other') || '').trim();
    if (/อื่น/i.test(occTypeVal) && !occOtherVal) {
      Swal.fire({
        icon: 'warning',
        title: 'กรุณาระบุอาชีพ',
        text: 'คุณเลือกอาชีพ "อื่นๆ" กรุณากรอกรายละเอียดอาชีพในช่องโปรดระบุก่อนบันทึก',
        confirmButtonColor: '#3D7A68'
      });
      return;
    }
    const checkPub = evaluatePublicTrackForm();
    if (checkPub.score1000Alert) {
      const confirmRes = await Swal.fire({
        icon: 'warning',
        title: 'คะแนนถึงเกณฑ์ 1,000 คะแนนแล้ว!',
        text: 'คะแนนสะสมของคุณถึง 1,000 คะแนนแล้ว ต้องการปรับสถานะข้อ 2 เป็น "เก็บคะแนนครบ 1,000 คะแนนแล้ว (รอเปิดสิทธิ์)" ก่อนบันทึกหรือไม่?',
        showCancelButton: true,
        confirmButtonText: 'ปรับเป็นครบ 1,000 แล้วบันทึก',
        cancelButtonText: 'บันทึกตามที่เลือกไว้',
        confirmButtonColor: '#3D7A68'
      });
      if (confirmRes.isConfirmed) {
        autoUpgradePublicGeminiStatus();
        fd.set('gemini_ent_status', 'pending_activation');
      }
    }
  }

  if (!isRegOnly && selectedIds.length === 0) {
    Swal.fire({
      icon: 'warning',
      title: 'กรุณาเลือกหลักสูตร',
      text: 'โปรดติ๊กเลือกหลักสูตรที่เรียนจบอย่างน้อย 1 รายการ หรือติ๊กช่อง "บันทึกเฉพาะสถานะการสมัคร (ยังไม่ได้เรียนจบหลักสูตร)"',
      confirmButtonColor: '#3D7A68'
    });
    return;
  }

  Swal.fire({
    title: 'กำลังบันทึกข้อมูล...',
    text: 'หากแนบไฟล์ใบรับรอง ระบบกำลังส่งไฟล์เข้า Google Drive หน่วยงาน',
    allowOutsideClick: false,
    didOpen: () => Swal.showLoading()
  });

  try {
    const fullName = (fd.get('full_name') || '').trim() || 'ประชาชนผู้ไม่ประสงค์ออกนาม';
    const rawUnitVal = fd.get('unit_id') || document.getElementById(`${groupType}_unit_id`)?.value || (currentUser ? currentUser.unit_id : '');
    const rawSubVal = fd.get('subdistrict_id') || document.getElementById(`${groupType}_subdistrict_id`)?.value || (currentUser ? currentUser.subdistrict_id : '');
    const unitId = parseInt(rawUnitVal);
    const subdistrictId = rawSubVal ? parseInt(rawSubVal) : null;
    const certFile = fd.get('cert_file');
    const missingConsents = fd.getAll('missing_consent');
    const issueFlags = fd.getAll('issue_flags');

    let certUrl = null;
    if (!isRegOnly && certFile && certFile.size > 0) {
      const folderMap = { staff: 'บุคลากร', student: 'นักศึกษา', public: 'ประชาชน' };
      certUrl = await uploadCertToDrive(certFile, folderMap[groupType], fullName);
    }

    let learnerRefId = 0;
    let learnerTypeEnum = 'staff';
    let createdNewStaffCreds = null;

    // ฟังก์ชันช่วย Strip คอลัมน์ใหม่หากฐานข้อมูลยังไม่ได้รันสคริปต์ phase4_5 / phase4_11
    const stripNewCols = (obj) => {
      const copy = { ...obj };
      delete copy.dole_consent_status;
      delete copy.dole_missing_consents;
      delete copy.issue_flags;
      delete copy.citizen_channel;
      delete copy.aipass_certs;
      delete copy.aipass_courses;
      return copy;
    };

    if (groupType === 'staff') {
      learnerTypeEnum = 'staff';
      const doleStatus = fd.get('dole_ld_status') || 'not_registered';
      const consentStatus = (doleStatus === 'not_registered' || doleStatus === 'registered_previously') ? 'NOT_APPLICABLE' : (fd.get('dole_consent_status') || 'unsure');
      const aipassStatus = fd.get('aipass_status') || 'registered';
      const gemStatus = aipassStatus === 'via_dole_ld'
        ? 'waiting_aipass_account'
        : (aipassStatus === 'not_registered' ? 'not_registered' : (fd.get('gemini_ent_status') || 'not_registered'));
      const isAipassReg = aipassStatus === 'registered';

      const staffPayload = {
        full_name: fullName,
        position: fd.get('position'),
        staff_category: fd.get('staff_category'),
        unit_id: unitId,
        subdistrict_id: subdistrictId,
        aipass_registered: isAipassReg,
        aipass_status: aipassStatus,
        aipass_score: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_score')) || 0),
        aipass_certs: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_certs')) || 0),
        aipass_courses: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_courses')) || 0),
        aipass_lessons: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_lessons')) || 0),
        dole_ld_status: doleStatus,
        dole_consent_status: consentStatus,
        dole_missing_consents: consentStatus === 'consented_partial' ? missingConsents : [],
        issue_flags: issueFlags,
        gemini_ent_status: gemStatus,
        gemini_ent_source: ['registered_new', 'registered_previously'].includes(doleStatus) ? 'dole_ld' : 'aipass_1000',
        gemini_ent_updated_at: new Date().toISOString()
      };

      let targetStaffId = null;
      const selectedStaffIdVal = document.getElementById('staff_selected_id')?.value || '';

      if (currentUser && currentUser.role === 'staff') {
        targetStaffId = currentUser.staff_id;
      } else if (staffFormMode === 'existing' && selectedStaffIdVal) {
        targetStaffId = parseInt(selectedStaffIdVal);
      } else if (staffFormMode === 'existing' || !canViewPersonalNames()) {
        // ค้นหาว่าชื่อ-สกุลตรงกับรายชื่อที่มีอยู่แล้วในหน่วยงานหรือไม่ เพื่อป้องกันซ้ำซ้อน
        const matched = staffRosterCache.find(s =>
          (s.full_name || '').trim() === fullName && String(s.unit_id) === String(unitId)
        );
        if (matched) {
          targetStaffId = matched.staff_id;
        } else if (!canViewPersonalNames()) {
          const { data: exactStaff } = await db.from('v_users_staff_public')
            .select('staff_id')
            .eq('role', 'staff')
            .eq('is_active', true)
            .eq('unit_id', unitId)
            .eq('full_name', fullName)
            .maybeSingle();
          if (exactStaff && exactStaff.staff_id) targetStaffId = exactStaff.staff_id;
        }
      }

      if (targetStaffId) {
        // หากยังไม่ได้เข้าสู่ระบบและเลือกจากรายชื่อเดิม (ซึ่งแสดงเฉพาะชื่อ) ห้ามเขียนทับนามสกุลเดิมในฐานข้อมูล
        if (!canViewPersonalNames()) {
          const origStaff = staffRosterCache.find(s => String(s.staff_id) === String(targetStaffId));
          if (origStaff && formatFirstNameOnly(origStaff.full_name) === fullName) {
            delete staffPayload.full_name;
          }
        }
        let { error: updErr } = await db.from('users_staff').update(staffPayload).eq('staff_id', targetStaffId);
        if (updErr && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status|aipass_certs|aipass_courses)/i.test(updErr.message)) {
          ({ error: updErr } = await db.from('users_staff').update(stripNewCols(staffPayload)).eq('staff_id', targetStaffId));
        }
        if (updErr) throw updErr;
        learnerRefId = targetStaffId;
      } else {
        // บันทึกเพิ่มบุคลากรใหม่ (ขยายเพิ่มได้ไม่จำกัดต่อจาก 138 คน) พร้อมสร้าง Username/Password อัตโนมัติ
        let nextNum = 139;
        try {
          const { data: existingUnames } = await db.from('users_staff').select('username').ilike('username', 'lpn%');
          (existingUnames || []).forEach(r => {
            const m = /^lpn(\d+)$/i.exec(r.username || '');
            if (m) nextNum = Math.max(nextNum, parseInt(m[1], 10) + 1);
          });
        } catch (e) {}
        const newUsername = `lpn${String(nextNum).padStart(3, '0')}`;
        const newPwd = 'lpn2569';
        const insertObj = {
          username: newUsername,
          password_hash: newPwd,
          role: 'staff',
          is_active: true,
          must_change_pwd: true,
          ...staffPayload
        };
        let { data: staffData, error: staffErr } = await db.from('users_staff').insert([insertObj]).select('staff_id').single();
        if (staffErr && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status|aipass_certs|aipass_courses)/i.test(staffErr.message)) {
          ({ data: staffData, error: staffErr } = await db.from('users_staff').insert([stripNewCols(insertObj)]).select('staff_id').single());
        }
        if (staffErr) throw staffErr;
        learnerRefId = staffData.staff_id;
        createdNewStaffCreds = { username: newUsername, password: newPwd };
        await writeAuditLog('audit', 'เพิ่มบุคลากรใหม่ผ่านฟอร์มรายงาน', `เพิ่ม ${fullName} (${newUsername})`);
      }

    } else if (groupType === 'student') {
      const eduLevel = fd.get('education_level');
      const enumMap = { 'ประถม': 'student_primary', 'ม.ต้น': 'student_junior', 'ม.ปลาย': 'student_senior', 'ปวช.': 'student_vocational' };
      learnerTypeEnum = enumMap[eduLevel] || 'student_primary';
      const aipassStatus = fd.get('aipass_status') || 'registered';
      let doleStatus = fd.get('dole_ld_status') || 'not_registered';
      if (aipassStatus === 'foreign_ineligible' && ['registered_new', 'registered_previously'].includes(doleStatus)) {
        doleStatus = 'registered_gcode_foreign';
      }
      const consentStatus = (aipassStatus === 'foreign_ineligible' || ['not_registered', 'under_15', 'registered_previously', 'registered_gcode_foreign'].includes(doleStatus)) ? 'NOT_APPLICABLE' : (fd.get('dole_consent_status') || 'unsure');
      const gemStatus = aipassStatus === 'via_dole_ld'
        ? 'waiting_aipass_account'
        : (aipassStatus === 'foreign_ineligible'
            ? 'foreign_ineligible'
            : (aipassStatus === 'under_15'
                ? 'under_15_ineligible'
                : (aipassStatus === 'not_registered' ? 'not_registered' : (fd.get('gemini_ent_status') || 'not_registered'))));
      const isAipassReg = aipassStatus === 'registered';

      const stuPayload = {
        full_name: fullName,
        education_level: eduLevel,
        academic_term: activeTermCode,
        unit_id: unitId,
        subdistrict_id: subdistrictId,
        aipass_registered: isAipassReg,
        aipass_status: aipassStatus,
        aipass_score: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_score')) || 0),
        aipass_certs: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_certs')) || 0),
        aipass_courses: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_courses')) || 0),
        aipass_lessons: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_lessons')) || 0),
        dole_ld_status: doleStatus,
        dole_consent_status: consentStatus,
        dole_missing_consents: consentStatus === 'consented_partial' ? missingConsents : [],
        issue_flags: issueFlags,
        gemini_ent_status: gemStatus,
        gemini_ent_source: ['under_15', 'foreign_ineligible'].includes(aipassStatus) ? 'not_eligible' : (['registered_new', 'registered_previously'].includes(doleStatus) ? 'dole_ld' : 'aipass_1000')
      };
      let targetStuId = null;
      const selectedStuIdVal = document.getElementById('student_selected_id')?.value || '';
      if (studentFormMode === 'existing' && selectedStuIdVal) {
        targetStuId = parseInt(selectedStuIdVal);
      } else {
        // ตรวจหาชื่อซ้ำในหน่วยงานและภาคเรียนเดียวกันเพื่ออัปเดตแทนการสร้างแถวเบิ้ล
        const { data: dupStu } = await db.from('learners_students')
          .select('student_id')
          .eq('full_name', fullName)
          .eq('unit_id', unitId)
          .eq('academic_term', activeTermCode)
          .limit(1);
        if (dupStu && dupStu.length) targetStuId = dupStu[0].student_id;
      }

      if (targetStuId) {
        let { error: updErr } = await db.from('learners_students').update(stuPayload).eq('student_id', targetStuId);
        if (updErr && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status|aipass_certs|aipass_courses)/i.test(updErr.message)) {
          ({ error: updErr } = await db.from('learners_students').update(stripNewCols(stuPayload)).eq('student_id', targetStuId));
        }
        if (updErr) throw updErr;
        learnerRefId = targetStuId;
      } else {
        let { data: stuData, error: stuErr } = await db.from('learners_students').insert([stuPayload]).select('student_id').single();
        if (stuErr && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status|aipass_certs|aipass_courses)/i.test(stuErr.message)) {
          ({ data: stuData, error: stuErr } = await db.from('learners_students').insert([stripNewCols(stuPayload)]).select('student_id').single());
        }
        if (stuErr) throw stuErr;
        learnerRefId = stuData.student_id;
      }

    } else if (groupType === 'public') {
      // ประชาชนใช้เส้นทางตรง AiPASS — บันทึก DOLE LD เป็น NOT_APPLICABLE อัตโนมัติ
      learnerTypeEnum = 'public';
      const aipassStatus = fd.get('aipass_status') || 'registered';
      const isAipassReg = ['registered', 'account_unverified'].includes(aipassStatus);
      const gemStatus = isNoAipassAccount ? 'not_registered' : (fd.get('gemini_ent_status') || 'not_registered');
      const pubPayload = {
        full_name: fullName,
        gender: fd.get('gender'),
        age: parseInt(fd.get('age')),
        occupation_type: fd.get('occupation_type'),
        occupation_other: /อื่น/i.test(String(fd.get('occupation_type') || '')) ? ((fd.get('occupation_other') || '').trim() || null) : null,
        unit_id: unitId,
        subdistrict_id: subdistrictId,
        aipass_registered: isAipassReg,
        aipass_status: aipassStatus,
        dole_ld_status: 'NOT_APPLICABLE',
        dole_consent_status: 'NOT_APPLICABLE',
        dole_missing_consents: [],
        citizen_channel: fd.get('citizen_channel') || 'teacher_support',
        issue_flags: issueFlags,
        aipass_score: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_score')) || 0),
        aipass_certs: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_certs')) || 0),
        aipass_courses: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_courses')) || 0),
        aipass_lessons: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_lessons')) || 0),
        gemini_ent_status: gemStatus,
        gemini_ent_source: 'aipass_1000'
      };
      let targetPubId = null;
      if (fullName && fullName !== 'ประชาชนผู้ไม่ประสงค์ออกนาม') {
        const { data: dupPub } = await db.from('learners_public')
          .select('public_id')
          .eq('full_name', fullName)
          .eq('unit_id', unitId)
          .limit(1);
        if (dupPub && dupPub.length) targetPubId = dupPub[0].public_id;
      }

      if (targetPubId) {
        let { error: pubUpdErr } = await db.from('learners_public').update(pubPayload).eq('public_id', targetPubId);
        if (pubUpdErr && /(dole_consent_status|dole_missing_consents|issue_flags|citizen_channel|aipass_status|dole_ld_status|aipass_certs|aipass_courses)/i.test(pubUpdErr.message)) {
          const safePub = stripNewCols(pubPayload);
          delete safePub.dole_ld_status;
          delete safePub.aipass_status;
          ({ error: pubUpdErr } = await db.from('learners_public').update(safePub).eq('public_id', targetPubId));
        }
        if (pubUpdErr) throw pubUpdErr;
        learnerRefId = targetPubId;
      } else {
        let { data: pubData, error: pubErr } = await db.from('learners_public').insert([pubPayload]).select('public_id').single();
        if (pubErr && /(dole_consent_status|dole_missing_consents|issue_flags|citizen_channel|aipass_status|dole_ld_status|aipass_certs|aipass_courses)/i.test(pubErr.message)) {
          const safePub = stripNewCols(pubPayload);
          delete safePub.dole_ld_status;
          delete safePub.aipass_status;
          ({ data: pubData, error: pubErr } = await db.from('learners_public').insert([safePub]).select('public_id').single());
        }
        if (pubErr) throw pubErr;
        learnerRefId = pubData.public_id;
      }
    }

    const usageChoiceVal = isNoAipassAccount ? null : (fd.get('usage_choice') || null);
    const usageCustomVal = isNoAipassAccount ? null : (fd.get('usage_custom') || null);

    let newCourseIds = selectedIds;
    let skippedDupCourses = 0;
    if (!isRegOnly && selectedIds.length > 0) {
      // กันการบันทึกหลักสูตรซ้ำสำหรับผู้เรียนคนเดิมในภาคเรียนเดียวกัน
      const { data: existingCourseRecs } = await db.from('learning_records')
        .select('course_id')
        .eq('term_id', activeTermId)
        .eq('learner_type', learnerTypeEnum)
        .eq('learner_ref_id', learnerRefId)
        .eq('record_mode', 'course_completed');
      const existingSet = new Set((existingCourseRecs || []).map(r => r.course_id));
      newCourseIds = selectedIds.filter(cid => !existingSet.has(cid));
      skippedDupCourses = selectedIds.length - newCourseIds.length;
    }

    const recordsToInsert = isRegOnly
      ? [{
          round_id: activeRoundId,
          term_id: activeTermId,
          learner_type: learnerTypeEnum,
          learner_ref_id: learnerRefId,
          unit_id: unitId,
          subdistrict_id: subdistrictId,
          course_id: null,
          record_mode: 'registration_only',
          cert_drive_url: null,
          usage_choice: usageChoiceVal,
          usage_custom: usageCustomVal,
          future_interest: fd.get('future_interest') || null
        }]
      : newCourseIds.map(cid => {
          const courseObj = allCourses.find(c => c.course_id === cid);
          const allowCert = !!(courseObj && courseObj.has_certificate);
          return {
            round_id: activeRoundId,
            term_id: activeTermId,
            learner_type: learnerTypeEnum,
            learner_ref_id: learnerRefId,
            unit_id: unitId,
            subdistrict_id: subdistrictId,
            course_id: cid,
            record_mode: 'course_completed',
            cert_drive_url: allowCert ? certUrl : null,
            usage_choice: usageChoiceVal,
            usage_custom: usageCustomVal,
            future_interest: fd.get('future_interest') || null
          };
        });

    if (recordsToInsert.length > 0) {
      let { error: recErr } = await db.from('learning_records').insert(recordsToInsert);
      if (recErr && /usage_choice/i.test(recErr.message)) {
        const fallbackRecs = recordsToInsert.map(r => ({ ...r, usage_choice: r.usage_choice || '-' }));
        ({ error: recErr } = await db.from('learning_records').insert(fallbackRecs));
      }
      if (recErr) throw recErr;
    }

    const extraNewStaffMsg = (typeof createdNewStaffCreds !== 'undefined' && createdNewStaffCreds)
      ? `<div class="mt-2 p-2.5 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-xs text-[#1B4E3C]">เพิ่มรายชื่อบุคลากรใหม่เข้าฐานข้อมูลแล้ว<br>Username: <strong>${createdNewStaffCreds.username}</strong> · รหัสผ่านเริ่มต้น: <strong>${createdNewStaffCreds.password}</strong></div>`
      : '';
    Swal.fire({
      icon: 'success',
      title: 'บันทึกข้อมูลเรียบร้อยแล้ว!',
      html: `<p class="text-sm">${isRegOnly
        ? 'บันทึกสถานะการสมัครและรับสิทธิ์เรียบร้อยแล้ว'
        : `บันทึกสถานะและผลการจบหลักสูตรจำนวน ${selectedIds.length} หลักสูตรเรียบร้อยแล้ว`}</p>${extraNewStaffMsg}`,
      confirmButtonColor: '#3D7A68'
    });

    form.reset();
    if (groupType === 'staff') {
      const selIdEl = document.getElementById('staff_selected_id');
      if (selIdEl && !(currentUser && currentUser.role === 'staff')) selIdEl.value = '';
      setStaffFormMode('existing');
      loadStaffRosterForForm();
    }
    if (groupType === 'student') {
      const sDole = document.getElementById('student_dole_ld_status');
      if (sDole) { sDole.dataset.autoSwitchedForeign = ''; sDole.dataset.prevNonForeignVal = ''; }
      const stuSelId = document.getElementById('student_selected_id');
      if (stuSelId) stuSelId.value = '';
      setStudentFormMode('existing');
      loadStudentRosterForForm();
    }
    if (groupType === 'public') {
      syncPublicOccupationOtherField(false);
    }
    selectedCoursesMap[groupType].clear();
    document.getElementById(`${groupType}-selected-count`).textContent = '0';
    document.getElementById(`${groupType}-course-picker-wrap`).classList.remove('hidden');
    document.getElementById(`${groupType}-cert-upload-box`).classList.add('hidden');
    applyRoleUI();
    applyFormScopeLocks();
    renderMultiCourseList(groupType);
    if (groupType === 'public') evaluatePublicTrackForm();
    else evaluateDualTrackForm(groupType);
    loadDashboardData();
    loadGroupReportList(groupType);

  } catch (err) {
    console.error('Submit error:', err);
    Swal.fire({ icon: 'error', title: 'เกิดข้อผิดพลาด', text: err.message, confirmButtonColor: '#E07A5F' });
  }
}


// ======================== STUDENT ROSTER PICKER (ภาคเรียนปัจจุบัน) ========================
async function loadStudentRosterForForm() {
  try {
    const access = getUserAccessScope();
    const uEl = document.getElementById('student_unit_id');
    const sEl = document.getElementById('student_subdistrict_id');
    const targetUnitId = !access.canSelectUnit && access.lockedUnitId
      ? parseInt(access.lockedUnitId)
      : (uEl && uEl.value ? parseInt(uEl.value) : null);
    const targetSubId = !access.canSelectSub && access.lockedSubId
      ? parseInt(access.lockedSubId)
      : (sEl && sEl.value ? parseInt(sEl.value) : null);

    // ถ้ายังไม่ล็อกอิน (Guest) ให้ซ่อนรายชื่อนักศึกษาเดิม (PDPA) และเปิดโหมดกรอกใหม่ทันที
    const panel = document.getElementById('student-roster-panel');
    if (!canViewPersonalNames()) {
      studentRosterCache = [];
      if (panel) panel.classList.add('hidden');
      studentFormMode = 'new';
      return;
    }
    if (panel) panel.classList.remove('hidden');

    const { data } = await fetchAllRows(() => {
      let q = db.from('learners_students')
        .select('*')
        .eq('academic_term', activeTermCode)
        .order('full_name', { ascending: true });
      if (targetUnitId) q = q.eq('unit_id', targetUnitId);
      if (targetSubId) q = q.eq('subdistrict_id', targetSubId);
      return q;
    });
    studentRosterCache = data || [];

    const cntEl = document.getElementById('student-roster-count');
    if (cntEl) cntEl.textContent = studentRosterCache.length.toLocaleString();
    filterStudentRosterSelect();
  } catch (err) {
    console.warn('Load student roster error:', err.message);
  }
}

function onStudentFormUnitChange() {
  populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);
  if (studentFormMode === 'existing') {
    const selIdEl = document.getElementById('student_selected_id');
    if (selIdEl) selIdEl.value = '';
  }
  loadStudentRosterForForm();
}

function setStudentFormMode(mode) {
  studentFormMode = mode;
  const btnEx = document.getElementById('student-mode-existing');
  const btnNew = document.getElementById('student-mode-new');
  const pickerWrap = document.getElementById('student-roster-picker-wrap');
  const newHint = document.getElementById('student-new-mode-hint');
  const badge = document.getElementById('student-mode-badge');

  if (btnEx) btnEx.classList.toggle('active', mode === 'existing');
  if (btnNew) btnNew.classList.toggle('active', mode === 'new');
  if (pickerWrap) pickerWrap.classList.toggle('hidden', mode !== 'existing');
  if (newHint) newHint.classList.toggle('hidden', mode !== 'new');
  if (badge) {
    badge.textContent = mode === 'new'
      ? 'โหมดเพิ่มนักศึกษาใหม่ (บันทึกเพิ่มในภาคเรียนนี้)'
      : 'เลือกชื่อเพื่ออัปเดตคะแนน/สถานะ (ไม่ซ้ำซ้อน)';
  }

  const selIdEl = document.getElementById('student_selected_id');
  const selDrop = document.getElementById('student-roster-select');
  const nameEl = document.getElementById('student_full_name');
  if (mode === 'new') {
    if (selIdEl) selIdEl.value = '';
    if (selDrop) selDrop.value = '';
    if (nameEl) { nameEl.value = ''; nameEl.focus(); }
  }
}

function filterStudentRosterSelect() {
  const sel = document.getElementById('student-roster-select');
  if (!sel) return;
  const kw = (document.getElementById('student-roster-search')?.value || '').toLowerCase().trim();
  const list = studentRosterCache.filter(s => {
    if (!kw) return true;
    const hay = `${s.full_name || ''} ${s.education_level || ''}`.toLowerCase();
    return hay.includes(kw);
  });

  const curVal = document.getElementById('student_selected_id')?.value || sel.value || '';
  sel.innerHTML = `<option value="">— เลือกรายชื่อนักศึกษา (${list.length.toLocaleString()} คน) เพื่อดึงข้อมูลอัตโนมัติ —</option>` +
    list.slice(0, 800).map(s => {
      const subObj = allSubdistricts.find(x => x.subdistrict_id === s.subdistrict_id);
      const subTag = subObj ? ` · ${subObj.subdistrict_name}` : '';
      const usedTag = isAipassRegistered(s) ? ` ✓ เข้าใช้ (${Number(s.aipass_score || 0).toLocaleString()} คะแนน)` : ' • ยังไม่เข้าใช้';
      return `<option value="${s.student_id}">${s.full_name} [${s.education_level || '-'}]${subTag}${usedTag}</option>`;
    }).join('');

  if (curVal && list.some(s => String(s.student_id) === String(curVal))) {
    sel.value = curVal;
  }
}

function onSelectStudentRoster() {
  const sel = document.getElementById('student-roster-select');
  const stuId = sel ? sel.value : '';
  const selIdEl = document.getElementById('student_selected_id');
  if (selIdEl) selIdEl.value = stuId;

  const stu = studentRosterCache.find(s => String(s.student_id) === String(stuId));
  if (!stu) return;

  const nameEl = document.getElementById('student_full_name');
  const lvlEl = document.getElementById('student_education_level');
  const subEl = document.getElementById('student_subdistrict_id');
  const doleEl = document.getElementById('student_dole_ld_status');
  const consEl = document.getElementById('student_dole_consent_status');
  const aipEl = document.getElementById('student_aipass_status');
  const gemEl = document.getElementById('student_gemini_status');
  const scoreEl = document.getElementById('student_aipass_score');
  const certsEl = document.getElementById('student_aipass_certs');
  const coursesEl = document.getElementById('student_aipass_courses');
  const lessEl = document.getElementById('student_aipass_lessons');

  if (nameEl) nameEl.value = stu.full_name || '';
  if (lvlEl && stu.education_level) lvlEl.value = stu.education_level;

  const access = getUserAccessScope();
  if (subEl && !access.lockedSubId && stu.subdistrict_id) subEl.value = stu.subdistrict_id;

  const effDole = getEffectiveDoleStatus(stu, 'student');
  const effCons = getEffectiveDoleConsent(stu, 'student');
  const effAip = getEffectiveAipassStatus(stu);
  const effGem = getEffectiveGeminiStatus(stu, 'student');
  if (doleEl && Array.from(doleEl.options).some(o => o.value === effDole)) doleEl.value = effDole;
  if (consEl && Array.from(consEl.options).some(o => o.value === effCons)) consEl.value = effCons;
  if (aipEl && Array.from(aipEl.options).some(o => o.value === effAip)) aipEl.value = effAip;
  if (gemEl && Array.from(gemEl.options).some(o => o.value === effGem)) gemEl.value = effGem;
  if (scoreEl) scoreEl.value = Number(stu.aipass_score || 0);
  if (certsEl) certsEl.value = Number(stu.aipass_certs || 0);
  if (coursesEl) coursesEl.value = Number(stu.aipass_courses || 0);
  if (lessEl) lessEl.value = Number(stu.aipass_lessons || 0);

  evaluateDualTrackForm('student');
}

// ======================== STUDENT EXCEL BULK IMPORT (ภาคเรียน 2/2569 — จังหวัด / อำเภอ / ตำบล) ========================
function downloadStudentImportTemplate() {
  const scope = getActiveDashboardScope();
  const sampleUnitName = scope.unitObj ? scope.unitObj.unit_name : 'สกร.ระดับอำเภอเมืองลำพูน';
  const sampleSubName = scope.subObj
    ? scope.subObj.subdistrict_name
    : (allSubdistricts.find(s => (!scope.unitId || String(s.unit_id) === String(scope.unitId)) && s.subdistrict_type === 'tambon')?.subdistrict_name || 'ต้นธง');

  const sampleRows = [
    { 'ชื่อ-สกุล': 'นายสมชาย ตัวอย่าง', 'ระดับชั้น': 'ม.ปลาย', 'สกร.ระดับอำเภอ': sampleUnitName, 'ศกร.ระดับตำบล': sampleSubName, 'สถานะ_AiPass': 'ยังไม่สมัคร', 'คะแนน': 0, 'ใบรับรอง': 0, 'คอร์ส': 0, 'บทเรียน': 0 },
    { 'ชื่อ-สกุล': 'นางสาวสมหญิง ตัวอย่าง', 'ระดับชั้น': 'ม.ต้น', 'สกร.ระดับอำเภอ': sampleUnitName, 'ศกร.ระดับตำบล': sampleSubName, 'สถานะ_AiPass': 'สมัครแล้ว', 'คะแนน': 1200, 'ใบรับรอง': 3, 'คอร์ส': 5, 'บทเรียน': 25 },
    { 'ชื่อ-สกุล': 'เด็กชายก้อง ตัวอย่าง', 'ระดับชั้น': 'ประถม', 'สกร.ระดับอำเภอ': sampleUnitName, 'ศกร.ระดับตำบล': sampleSubName, 'สถานะ_AiPass': 'อายุต่ำกว่า 15 ปี', 'คะแนน': 0, 'ใบรับรอง': 0, 'คอร์ส': 0, 'บทเรียน': 0 },
    { 'ชื่อ-สกุล': 'นายวิชัย ตัวอย่าง', 'ระดับชั้น': 'ปวช.', 'สกร.ระดับอำเภอ': sampleUnitName, 'ศกร.ระดับตำบล': sampleSubName, 'สถานะ_AiPass': 'ยังไม่สมัคร', 'คะแนน': 0, 'ใบรับรอง': 0, 'คอร์ส': 0, 'บทเรียน': 0 }
  ];

  const filteredSubs = allSubdistricts.filter(s => !scope.lockedUnitId || String(s.unit_id) === String(scope.lockedUnitId));
  const refSubs = filteredSubs.map(s => {
    const u = allUnits.find(x => x.unit_id === s.unit_id);
    return {
      'รหัสอำเภอ (unit_code)': u ? u.unit_code : '',
      'สกร.ระดับอำเภอ': u ? u.unit_name : '',
      'ศกร.ระดับตำบล (คัดลอกไปใส่ได้เลย)': s.subdistrict_name
    };
  });

  const wb = XLSX.utils.book_new();
  const wsMain = XLSX.utils.json_to_sheet(sampleRows);
  wsMain['!cols'] = [{ wch: 26 }, { wch: 12 }, { wch: 28 }, { wch: 20 }, { wch: 18 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, wsMain, `นำเข้านักศึกษา_${activeTermCode.replace('/', '-')}`);
  if (refSubs.length) {
    const wsRef = XLSX.utils.json_to_sheet(refSubs);
    wsRef['!cols'] = [{ wch: 20 }, { wch: 28 }, { wch: 28 }];
    XLSX.utils.book_append_sheet(wb, wsRef, 'รายชื่ออำเภอและตำบล');
  }
  XLSX.writeFile(wb, `เทมเพลตนำเข้ารายชื่อนักศึกษา_${activeTermCode.replace('/', '-')}_${scope.shortSlug}.xlsx`);
}

function normalizeStudentLevel(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  if (s.includes('ปวช') || s.includes('อาชีว') || s.includes('voc')) return 'ปวช.';
  if (s.includes('ปลาย') || s.includes('ม.4') || s.includes('ม.5') || s.includes('ม.6') || s.includes('ม4') || s.includes('ม5') || s.includes('ม6')) return 'ม.ปลาย';
  if (s.includes('ต้น') || s.includes('ม.1') || s.includes('ม.2') || s.includes('ม.3') || s.includes('ม1') || s.includes('ม2') || s.includes('ม3')) return 'ม.ต้น';
  if (s.includes('ประถม') || s.includes('ป.1') || s.includes('ป.2') || s.includes('ป.3') || s.includes('ป.4') || s.includes('ป.5') || s.includes('ป.6')) return 'ประถม';
  return null;
}

function normalizeImportAipassStatus(raw, scoreVal) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return scoreVal > 0 ? 'registered' : 'not_registered';
  if (s.includes('ต่างด้าว') || s.includes('foreign') || s.includes('g-code') || s.includes('gcode')) return 'foreign_ineligible';
  if (s.includes('15') || s.includes('under_15') || s.includes('ต่ำกว่า')) return 'under_15';
  if (s.includes('dole') || s.includes('รอเปิด') || s.includes('via_dole')) return 'via_dole_ld';
  if (s.includes('ยังไม่') || s.includes('not_reg') || s === 'no' || s === '0' || s === '-') return 'not_registered';
  if (s.includes('สมัครแล้ว') || s.includes('เข้าใช้') || s.includes('registered') || s === '/' || s === 'yes' || s === '1') return 'registered';
  return scoreVal > 0 ? 'registered' : 'not_registered';
}


// ======================== STUDENT TERM ROLLOVER (ยกยอดรายชื่อนักศึกษาข้ามภาคเรียน เช่น 2/2569 -> 1/2570) ========================
function ensureStudentRolloverButtons() {
  const canRoll = !!(currentUser && ['super_admin', 'district_admin', 'subdistrict_admin'].includes(currentUser.role));

  // 1) ปุ่มในหน้ารายงานสำหรับนักศึกษา (ข้างปุ่มนำเข้า Excel)
  const btnStuImp = document.getElementById('btnStudentBulkImport');
  if (btnStuImp && btnStuImp.parentElement && !document.getElementById('btnStudentRolloverTerm')) {
    const btn = document.createElement('button');
    btn.id = 'btnStudentRolloverTerm';
    btn.type = 'button';
    btn.onclick = openStudentRolloverModal;
    btn.className = 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#2C5C4E] text-white text-xs font-medium hover:bg-[#1E4338] transition shadow-xs whitespace-nowrap' + (canRoll ? '' : ' hidden');
    btn.innerHTML = '🔄 ยกยอดรายชื่อนักศึกษาจากภาคเรียนเดิมไป 1/2570';
    btnStuImp.parentElement.insertBefore(btn, btnStuImp.nextSibling);
  }

  // 2) ปุ่มในหน้ารายงานรายบุคคล (ข้างปุ่มนำเข้านักศึกษา Excel)
  const btnIndImp = document.getElementById('btnIndImportStudents');
  if (btnIndImp && btnIndImp.parentElement && !document.getElementById('btnIndStudentRolloverTerm')) {
    const btn2 = document.createElement('button');
    btn2.id = 'btnIndStudentRolloverTerm';
    btn2.type = 'button';
    btn2.onclick = openStudentRolloverModal;
    btn2.className = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#2C5C4E] text-white text-xs font-medium hover:bg-[#1E4338] transition shadow-xs whitespace-nowrap' + (canRoll ? '' : ' hidden');
    btn2.innerHTML = '🔄 ยกยอดรายชื่อนักศึกษาไป 1/2570';
    btnIndImp.parentElement.insertBefore(btn2, btnIndImp.nextSibling);
  }
}

function updateRolloverSubdistrictOptions() {
  const access = getUserAccessScope();
  const uEl = document.getElementById('roll-unit');
  const sEl = document.getElementById('roll-sub');
  if (!uEl || !sEl) return;

  if (!access.canSelectSub && access.lockedSubId) {
    const ownSub = allSubdistricts.find(s => String(s.subdistrict_id) === String(access.lockedSubId));
    sEl.innerHTML = ownSub
      ? `<option value="${ownSub.subdistrict_id}">${ownSub.subdistrict_name}</option>`
      : '<option value="">ศกร.ระดับตำบลของตนเอง</option>';
    sEl.value = access.lockedSubId;
    sEl.disabled = true;
    return;
  }

  const uVal = uEl.value;
  if (!uVal) {
    sEl.innerHTML = '<option value="">ทุก ศกร.ระดับตำบล (ทั้งจังหวัด)</option>';
    sEl.value = '';
    sEl.disabled = true;
    return;
  }

  const subs = allSubdistricts.filter(s => String(s.unit_id) === String(uVal));
  sEl.innerHTML = '<option value="">ทุก ศกร.ระดับตำบลในอำเภอนี้</option>' +
    subs.map(s => `<option value="${s.subdistrict_id}">${s.subdistrict_name}</option>`).join('');
  sEl.disabled = false;
}

async function openStudentRolloverModal() {
  if (!currentUser || !['super_admin', 'district_admin', 'subdistrict_admin'].includes(currentUser.role)) {
    Swal.fire({
      icon: 'warning',
      title: 'กรุณาเข้าสู่ระบบ',
      text: 'เฉพาะแอดมินจังหวัด แอดมินอำเภอ หรือผู้ดูแล ศกร.ระดับตำบล เท่านั้นที่สามารถยกยอดรายชื่อนักศึกษาได้',
      confirmButtonColor: '#3D7A68'
    });
    return;
  }

  const isSuper = currentUser.role === 'super_admin';
  const access = getUserAccessScope();
  const termCodes = allTerms.map(t => t.term_code);
  const has1_2570 = termCodes.includes('1/2570');

  // เตรียมรายการภาคเรียนต้นทาง (ค่าเริ่มต้น 2/2569 ถ้ามี)
  const defaultSource = termCodes.includes('2/2569')
    ? '2/2569'
    : (allTerms.find(t => t.term_code !== '1/2570')?.term_code || activeTermCode);

  const sourceOptsHtml = allTerms.map(t =>
    `<option value="${t.term_code}" ${t.term_code === defaultSource ? 'selected' : ''}>${t.term_code} — ${t.term_name}</option>`
  ).join('');

  // เตรียมรายการภาคเรียนปลายทาง (ค่าเริ่มต้น 1/2570)
  const targetTermList = has1_2570
    ? allTerms
    : [{ term_code: '1/2570', term_name: 'ภาคเรียนที่ 1 ปีการศึกษา 2570 (สร้างอัตโนมัติ)' }, ...allTerms];
  const targetOptsHtml = targetTermList.map(t =>
    `<option value="${t.term_code}" ${t.term_code === '1/2570' ? 'selected' : ''}>${t.term_code} — ${t.term_name}</option>`
  ).join('');

  const distUnits = allUnits.filter(u => u.unit_type === 'district');
  let unitOptsHtml = '';
  if (access.canSelectUnit) {
    unitOptsHtml = '<option value="">ทุกอำเภอทั้งจังหวัดลำพูน (8 อำเภอ)</option>' +
      distUnits.map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
  } else {
    const ownUnit = allUnits.find(u => String(u.unit_id) === String(access.lockedUnitId));
    unitOptsHtml = ownUnit
      ? `<option value="${ownUnit.unit_id}">${ownUnit.unit_name}</option>`
      : '<option value="">อำเภอของตนเอง</option>';
  }

  const autoCreateHint = !has1_2570
    ? (isSuper
        ? `<div class="p-2.5 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C]">
             <label class="flex items-start gap-2 cursor-pointer">
               <input id="roll-autocreate-term" type="checkbox" checked class="mt-0.5 rounded accent-[#3D7A68]">
               <span>ยังไม่มีภาคเรียน <strong>1/2570</strong> ในระบบ — ให้ระบบสร้างภาคเรียน <strong>1/2570 (ภาคเรียนที่ 1 ปีการศึกษา 2570)</strong> ให้อัตโนมัติเมื่อกดยกยอด</span>
             </label>
           </div>`
        : `<div class="p-2.5 rounded-xl bg-[#FFF9EB] border border-[#FAE5B4] text-[#855A18]">
             ⚠ ขณะนี้แอดมินจังหวัดยังไม่ได้เปิดภาคเรียน <strong>1/2570</strong> ในระบบ — กรุณาแจ้งแอดมินจังหวัดเพิ่มภาคเรียน 1/2570 ก่อน (หรือเลือกภาคเรียนปลายทางอื่นที่มีอยู่แล้ว)
           </div>`)
    : '';

  const { value: cfg } = await Swal.fire({
    title: '🔄 ยกยอดรายชื่อนักศึกษาจากภาคเรียนเดิมไป 1/2570',
    width: 680,
    html: `
      <div class="text-left text-xs space-y-3">
        <div class="p-3 rounded-xl bg-[#F0F7FF] border border-[#C7E0FF] text-[#1E436B]">
          คัดลอกรายชื่อนักศึกษาจากภาคเรียนเดิมไปยังภาคเรียนใหม่โดย<strong>ไม่ทับข้อมูลภาคเรียนเดิม</strong> และ<strong>ข้ามรายชื่อที่มีอยู่แล้วในภาคเรียนปลายทางอัตโนมัติ</strong>
        </div>
        ${autoCreateHint}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label class="block font-semibold text-gray-700 mb-1">1. ภาคเรียนต้นทาง (ดึงรายชื่อจาก)</label>
            <select id="roll-source-term" class="w-full px-3 py-2 border rounded-xl bg-white">${sourceOptsHtml}</select>
          </div>
          <div>
            <label class="block font-semibold text-gray-700 mb-1">2. ภาคเรียนปลายทาง (ยกยอดไป)</label>
            <select id="roll-target-term" class="w-full px-3 py-2 border rounded-xl bg-white font-semibold text-[#2C5C4E]">${targetOptsHtml}</select>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label class="block font-semibold text-gray-700 mb-1">ขอบเขตอำเภอ</label>
            <select id="roll-unit" onchange="updateRolloverSubdistrictOptions()" ${access.canSelectUnit ? '' : 'disabled'} class="w-full px-3 py-2 border rounded-xl ${access.canSelectUnit ? 'bg-white' : 'bg-gray-100 text-gray-600'}">${unitOptsHtml}</select>
          </div>
          <div>
            <label class="block font-semibold text-gray-700 mb-1">ขอบเขต ศกร.ระดับตำบล</label>
            <select id="roll-sub" class="w-full px-3 py-2 border rounded-xl bg-white"></select>
          </div>
        </div>

        <div class="p-3 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC] space-y-2">
          <p class="font-semibold text-[#2C5C4E]">3. กำหนดการเลื่อนชั้น / ตัดผู้จบการศึกษา (ปรับเลือกได้รายระดับ)</p>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div>
              <label class="block text-[11px] text-gray-600 mb-1">ประถม →</label>
              <select id="roll-map-pri" class="w-full px-2 py-1.5 border rounded-lg bg-white text-[11px]">
                <option value="ประถม" selected>คงเดิม (ประถม)</option>
                <option value="ม.ต้น">เลื่อนชั้น → ม.ต้น</option>
                <option value="__skip__">ไม่ยกยอด (จบ/ออก)</option>
              </select>
            </div>
            <div>
              <label class="block text-[11px] text-gray-600 mb-1">ม.ต้น →</label>
              <select id="roll-map-jun" class="w-full px-2 py-1.5 border rounded-lg bg-white text-[11px]">
                <option value="ม.ต้น" selected>คงเดิม (ม.ต้น)</option>
                <option value="ม.ปลาย">เลื่อนชั้น → ม.ปลาย</option>
                <option value="__skip__">ไม่ยกยอด (จบ/ออก)</option>
              </select>
            </div>
            <div>
              <label class="block text-[11px] text-gray-600 mb-1">ม.ปลาย →</label>
              <select id="roll-map-sen" class="w-full px-2 py-1.5 border rounded-lg bg-white text-[11px]">
                <option value="ม.ปลาย" selected>คงเดิม (ม.ปลาย)</option>
                <option value="__skip__">ไม่ยกยอด (จบแล้ว)</option>
              </select>
            </div>
            <div>
              <label class="block text-[11px] text-gray-600 mb-1">ปวช. →</label>
              <select id="roll-map-voc" class="w-full px-2 py-1.5 border rounded-lg bg-white text-[11px]">
                <option value="ปวช." selected>คงเดิม (ปวช.)</option>
                <option value="__skip__">ไม่ยกยอด (จบแล้ว)</option>
              </select>
            </div>
          </div>
          <p class="text-[10px] text-[#6E7B75]">หมายเหตุ: นักศึกษา สกร. เรียนต่อเนื่องหลายภาคเรียน จึงตั้งค่าเริ่มต้นเป็น "คงระดับเดิม" แล้วค่อยไปแก้ไขเฉพาะรายที่เลื่อนชั้นหรือจบการศึกษาได้ภายหลัง</p>
        </div>

        <label class="flex items-start gap-2 cursor-pointer p-2.5 rounded-xl bg-white border border-[#EAE4DC]">
          <input id="roll-carry-progress" type="checkbox" checked class="mt-0.5 rounded accent-[#3D7A68]">
          <span><strong>ยกยอดสถานะเดิมและคะแนนสะสมไปด้วย</strong> (DOLE LD, การยินยอม 4 ข้อ, TH AI Passport, Gemini และคะแนน/ใบรับรอง/คอร์ส/บทเรียนเดิม) เพื่อให้สานต่อได้ทันทีโดยไม่ต้องกรอกซ้ำ</span>
        </label>
      </div>
    `,
    didOpen: () => updateRolloverSubdistrictOptions(),
    confirmButtonText: 'ตรวจสอบยอดก่อนยกยอด →',
    confirmButtonColor: '#2C5C4E',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const sourceTerm = document.getElementById('roll-source-term')?.value || '';
      const targetTerm = document.getElementById('roll-target-term')?.value || '';
      if (!sourceTerm || !targetTerm) {
        Swal.showValidationMessage('กรุณาเลือกภาคเรียนต้นทางและปลายทาง');
        return false;
      }
      if (sourceTerm === targetTerm) {
        Swal.showValidationMessage('ภาคเรียนต้นทางและภาคเรียนปลายทางต้องไม่ซ้ำกัน');
        return false;
      }
      const targetExists = allTerms.some(t => t.term_code === targetTerm);
      const autoCreate = !!document.getElementById('roll-autocreate-term')?.checked;
      if (!targetExists && (!isSuper || !autoCreate)) {
        Swal.showValidationMessage(`ยังไม่มีภาคเรียน ${targetTerm} ในระบบ กรุณาแจ้งแอดมินจังหวัดเพิ่มภาคเรียนก่อน หรือติ๊กให้ระบบสร้างอัตโนมัติ`);
        return false;
      }
      return {
        sourceTerm,
        targetTerm,
        autoCreateTerm: !targetExists && isSuper && autoCreate,
        unitId: access.canSelectUnit ? (document.getElementById('roll-unit')?.value || '') : (access.lockedUnitId || ''),
        subId: access.canSelectSub ? (document.getElementById('roll-sub')?.value || '') : (access.lockedSubId || ''),
        levelMap: {
          'ประถม': document.getElementById('roll-map-pri')?.value || 'ประถม',
          'ม.ต้น': document.getElementById('roll-map-jun')?.value || 'ม.ต้น',
          'ม.ปลาย': document.getElementById('roll-map-sen')?.value || 'ม.ปลาย',
          'ปวช.': document.getElementById('roll-map-voc')?.value || 'ปวช.'
        },
        carryProgress: !!document.getElementById('roll-carry-progress')?.checked
      };
    }
  });
  if (!cfg) return;

  Swal.fire({ title: `กำลังดึงรายชื่อนักศึกษาจากภาคเรียน ${cfg.sourceTerm}...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  try {
    // ดึงรายชื่อต้นทาง + รายชื่อปลายทางที่มีอยู่แล้ว เพื่อป้องกันซ้ำ
    const [srcRes, dstRes] = await Promise.all([
      fetchAllRows(() => {
        let q = db.from('learners_students').select('*').eq('academic_term', cfg.sourceTerm).order('student_id', { ascending: true });
        if (cfg.unitId) q = q.eq('unit_id', parseInt(cfg.unitId));
        if (cfg.subId) q = q.eq('subdistrict_id', parseInt(cfg.subId));
        return q;
      }),
      fetchAllRows(() => {
        let q = db.from('learners_students').select('student_id, full_name, unit_id, subdistrict_id').eq('academic_term', cfg.targetTerm);
        if (cfg.unitId) q = q.eq('unit_id', parseInt(cfg.unitId));
        if (cfg.subId) q = q.eq('subdistrict_id', parseInt(cfg.subId));
        return q;
      })
    ]);

    const srcRows = srcRes.data || [];
    if (!srcRows.length) {
      Swal.fire({
        icon: 'info',
        title: `ไม่พบรายชื่อนักศึกษาในภาคเรียน ${cfg.sourceTerm}`,
        text: 'ไม่มีข้อมูลนักศึกษาในพื้นที่และภาคเรียนต้นทางที่เลือก',
        confirmButtonColor: '#3D7A68'
      });
      return;
    }

    const existingDstSet = new Set(
      (dstRes.data || []).map(r => `${String(r.full_name || '').trim()}_${r.unit_id}_${r.subdistrict_id || ''}`)
    );

    const toInsert = [];
    const seenSrcKeys = new Set();
    let skippedGrad = 0;
    let skippedDup = 0;
    const countByLevel = { 'ประถม': 0, 'ม.ต้น': 0, 'ม.ปลาย': 0, 'ปวช.': 0 };

    srcRows.forEach(s => {
      const origLevel = s.education_level || 'ประถม';
      const mappedLevel = cfg.levelMap[origLevel] !== undefined ? cfg.levelMap[origLevel] : origLevel;
      if (mappedLevel === '__skip__') {
        skippedGrad++;
        return;
      }

      const key = `${String(s.full_name || '').trim()}_${s.unit_id}_${s.subdistrict_id || ''}`;
      if (existingDstSet.has(key) || seenSrcKeys.has(key)) {
        skippedDup++;
        return;
      }
      seenSrcKeys.add(key);
      if (countByLevel[mappedLevel] !== undefined) countByLevel[mappedLevel]++;

      const carry = cfg.carryProgress;
      toInsert.push({
        full_name: String(s.full_name || '').trim(),
        education_level: mappedLevel,
        academic_term: cfg.targetTerm,
        unit_id: s.unit_id,
        subdistrict_id: s.subdistrict_id || null,
        aipass_registered: carry ? !!s.aipass_registered : false,
        aipass_status: carry ? (s.aipass_status || (s.aipass_registered ? 'registered' : 'not_registered')) : 'not_registered',
        aipass_score: carry ? Number(s.aipass_score || 0) : 0,
        aipass_certs: carry ? Number(s.aipass_certs || 0) : 0,
        aipass_courses: carry ? Number(s.aipass_courses || 0) : 0,
        aipass_lessons: carry ? Number(s.aipass_lessons || 0) : 0,
        dole_ld_status: carry ? (s.dole_ld_status || 'not_registered') : 'not_registered',
        dole_consent_status: carry ? (s.dole_consent_status || 'NOT_APPLICABLE') : 'NOT_APPLICABLE',
        dole_missing_consents: carry ? parseJsonArrayField(s.dole_missing_consents) : [],
        issue_flags: carry ? parseJsonArrayField(s.issue_flags) : [],
        gemini_ent_status: carry ? (s.gemini_ent_status || 'not_registered') : 'not_registered',
        gemini_ent_source: carry ? (s.gemini_ent_source || 'dole_ld') : 'dole_ld'
      });
    });

    if (!toInsert.length) {
      Swal.fire({
        icon: 'info',
        title: `ไม่มีรายชื่อใหม่ที่ต้องยกยอดไป ${cfg.targetTerm}`,
        html: `<div class="text-left text-xs space-y-1">
          <p>• รายชื่อในภาคเรียน ${cfg.sourceTerm}: <strong>${srcRows.length.toLocaleString()}</strong> คน</p>
          <p>• ข้ามเพราะมีอยู่แล้วใน ${cfg.targetTerm}: <strong>${skippedDup.toLocaleString()}</strong> คน</p>
          ${skippedGrad ? `<p>• ตัดออก (ไม่ยกยอด/จบแล้ว): <strong>${skippedGrad.toLocaleString()}</strong> คน</p>` : ''}
        </div>`,
        confirmButtonColor: '#3D7A68'
      });
      return;
    }

    const uObj = cfg.unitId ? allUnits.find(u => String(u.unit_id) === String(cfg.unitId)) : null;
    const sObj = cfg.subId ? allSubdistricts.find(s => String(s.subdistrict_id) === String(cfg.subId)) : null;
    const scopeTxt = sObj ? `${sObj.subdistrict_name} (${uObj ? uObj.unit_name : ''})` : (uObj ? uObj.unit_name : 'ทั้งจังหวัดลำพูน (8 อำเภอ)');

    const confirm = await Swal.fire({
      icon: 'question',
      title: `ยืนยันยกยอดนักศึกษา ${toInsert.length.toLocaleString()} คน ไปภาคเรียน ${cfg.targetTerm}?`,
      width: 580,
      html: `
        <div class="text-left text-xs space-y-2.5">
          <div class="p-3 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C] space-y-1">
            <p><strong>ต้นทาง → ปลายทาง:</strong> ${cfg.sourceTerm} → <strong>${cfg.targetTerm}</strong>${cfg.autoCreateTerm ? ' (สร้างภาคเรียนใหม่ให้อัตโนมัติ)' : ''}</p>
            <p><strong>ขอบเขตพื้นที่:</strong> ${scopeTxt}</p>
            <p><strong>จำนวนที่จะยกยอดใหม่:</strong> <strong>${toInsert.length.toLocaleString()} คน</strong></p>
            <p class="text-[11px]">แยกตามระดับปลายทาง: ประถม <strong>${countByLevel['ประถม']}</strong> · ม.ต้น <strong>${countByLevel['ม.ต้น']}</strong> · ม.ปลาย <strong>${countByLevel['ม.ปลาย']}</strong> · ปวช. <strong>${countByLevel['ปวช.']}</strong></p>
          </div>
          <div class="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC] text-[#4A5550] space-y-0.5">
            <p>• รายชื่อต้นทางทั้งหมดใน ${cfg.sourceTerm}: ${srcRows.length.toLocaleString()} คน</p>
            <p>• ข้ามชื่อที่มีอยู่แล้วใน ${cfg.targetTerm}: ${skippedDup.toLocaleString()} คน</p>
            ${skippedGrad ? `<p>• ตัดออกตามที่ตั้งค่า (ไม่ยกยอด): ${skippedGrad.toLocaleString()} คน</p>` : ''}
            <p>• การยกยอดสถานะ/คะแนนเดิม: <strong>${cfg.carryProgress ? 'ยกสถานะและคะแนนสะสมเดิมไปด้วย' : 'ยกเฉพาะรายชื่อ (เริ่มสถานะใหม่)'}</strong></p>
          </div>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: `ยืนยันยกยอด ${toInsert.length.toLocaleString()} คน`,
      confirmButtonColor: '#2C5C4E',
      cancelButtonText: 'ยกเลิก'
    });
    if (!confirm.isConfirmed) return;

    Swal.fire({ title: `กำลังยกยอดรายชื่อ ${toInsert.length.toLocaleString()} คน ไปภาคเรียน ${cfg.targetTerm}...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    // สร้างภาคเรียนปลายทางอัตโนมัติ (เฉพาะแอดมินจังหวัดและกรณีที่ยังไม่มี)
    if (cfg.autoCreateTerm) {
      const [semNo, budYear] = cfg.targetTerm.split('/');
      const termName = (semNo && budYear)
        ? `ภาคเรียนที่ ${semNo} ปีการศึกษา ${budYear}`
        : `ภาคเรียน ${cfg.targetTerm}`;
      const { error: termErr } = await db.from('academic_terms').insert([{
        term_code: cfg.targetTerm,
        term_name: termName,
        is_active: false
      }]);
      if (termErr) throw termErr;
      await writeAuditLog('audit', 'สร้างภาคเรียนอัตโนมัติก่อนยกยอด', `สร้างภาคเรียน ${cfg.targetTerm} (${termName})`);
    }

    const stripSafe = (o) => {
      const c = { ...o };
      delete c.dole_consent_status;
      delete c.dole_missing_consents;
      delete c.issue_flags;
      delete c.aipass_status;
      delete c.aipass_certs;
      delete c.aipass_courses;
      return c;
    };

    for (let i = 0; i < toInsert.length; i += 100) {
      const chunk = toInsert.slice(i, i + 100);
      let { error } = await db.from('learners_students').insert(chunk);
      if (error && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status|aipass_certs|aipass_courses)/i.test(error.message)) {
        ({ error } = await db.from('learners_students').insert(chunk.map(stripSafe)));
      }
      if (error) throw error;
    }

    await writeAuditLog(
      'audit',
      'ยกยอดรายชื่อนักศึกษาข้ามภาคเรียน',
      `ยกยอดจาก ${cfg.sourceTerm} -> ${cfg.targetTerm} จำนวน ${toInsert.length} คน (ข้ามซ้ำ ${skippedDup}, ตัดออก ${skippedGrad}) พื้นที่: ${scopeTxt}`
    );

    // โหลดรายชื่อภาคเรียนใหม่ (กรณีสร้าง 1/2570 ใหม่)
    if (cfg.autoCreateTerm) {
      await loadMasterData();
    }

    // ถามว่าต้องการสลับหน้าจอไปดูภาคเรียนปลายทางทันทีหรือไม่
    const switchRes = await Swal.fire({
      icon: 'success',
      title: `ยกยอดรายชื่อนักศึกษาสำเร็จ ${toInsert.length.toLocaleString()} คน!`,
      html: `<p class="text-xs text-[#4A5550]">นำรายชื่อเข้าภาคเรียน <strong>${cfg.targetTerm}</strong> เรียบร้อยแล้ว (ข้อมูลเดิมของ ${cfg.sourceTerm} ยังอยู่ครบสมบูรณ์)</p>`,
      showCancelButton: activeTermCode !== cfg.targetTerm,
      confirmButtonText: activeTermCode !== cfg.targetTerm ? `สลับมุมมองไปดูภาคเรียน ${cfg.targetTerm}` : 'เรียบร้อย',
      cancelButtonText: `อยู่ที่ภาคเรียน ${activeTermCode} ต่อ`,
      confirmButtonColor: '#3D7A68'
    });

    if (activeTermCode !== cfg.targetTerm && switchRes.isConfirmed) {
      const targetTermObj = allTerms.find(t => t.term_code === cfg.targetTerm);
      if (targetTermObj) {
        const sel = document.getElementById('globalTermSelect');
        if (sel) sel.value = String(targetTermObj.term_id);
        onGlobalTermChange();
      }
    } else {
      await loadStudentRosterForForm();
      await loadGroupReportList('student');
      await loadDashboardData();
      if (!document.getElementById('page-individual').classList.contains('hidden')) {
        await loadIndividualReportPage();
      }
    }
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'ยกยอดรายชื่อนักศึกษาไม่สำเร็จ', text: err.message });
  }
}

async function openBulkImportStudentsModal() {
  if (!currentUser || !['super_admin', 'district_admin', 'subdistrict_admin'].includes(currentUser.role)) {
    Swal.fire({
      icon: 'warning',
      title: 'กรุณาเข้าสู่ระบบก่อนนำเข้าไฟล์',
      text: 'เฉพาะบัญชีระดับจังหวัด อำเภอ หรือ ศกร.ระดับตำบล เท่านั้นที่สามารถนำเข้ารายชื่อนักศึกษาจาก Excel ได้',
      confirmButtonColor: '#3D7A68'
    });
    return;
  }

  const access = getUserAccessScope();
  const ownUnit = allUnits.find(u => String(u.unit_id) === String(access.lockedUnitId));
  const ownSub = allSubdistricts.find(s => String(s.subdistrict_id) === String(access.lockedSubId));
  const scopeNote = access.roleLevel === 'subdistrict'
    ? `🔒 บัญชีระดับตำบล: ระบบจะนำเข้านักศึกษาทั้งหมดลง <strong>${ownSub ? ownSub.subdistrict_name : '-'}</strong> (${ownUnit ? ownUnit.unit_name : '-'}) อัตโนมัติ (ในไฟล์ใส่แค่ <strong>ชื่อ-สกุล</strong> กับ <strong>ระดับชั้น</strong> ก็พอ)`
    : (access.roleLevel === 'district'
        ? `🔒 บัญชีระดับอำเภอ: ระบบล็อกนำเข้าเฉพาะ <strong>${ownUnit ? ownUnit.unit_name : '-'}</strong> (สามารถใส่คอลัมน์ <strong>ศกร.ระดับตำบล</strong> เพื่อนำเข้าหลายตำบลพร้อมกันได้)`
        : 'สิทธิ์ระดับจังหวัด: สามารถนำเข้านักศึกษาได้ทุกอำเภอและทุก ศกร.ระดับตำบล');

  const { value: formRes } = await Swal.fire({
    title: `นำเข้ารายชื่อนักศึกษาจาก Excel (ภาคเรียน ${activeTermCode})`,
    width: 640,
    html: `
      <div class="text-left text-xs space-y-3">
        <div class="p-3 rounded-xl bg-[#FFF2EE] border border-[#FBD8CE] text-[#7A3525] leading-relaxed">${scopeNote}</div>
        <div class="p-3 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC] text-[#4A5550] space-y-1">
          <p class="font-semibold text-[#2C5C4E]">คอลัมน์ที่รองรับในชีตแรกของไฟล์ (.xlsx / .xls / .csv):</p>
          <p>• <strong>จำเป็น:</strong> <code>ชื่อ-สกุล</code>, <code>ระดับชั้น</code> (ประถม / ม.ต้น / ม.ปลาย / ปวช.)</p>
          <p>• <strong>สังกัด (ระบบเติมให้อัตโนมัติถ้าล็อกสิทธิ์):</strong> <code>สกร.ระดับอำเภอ</code>, <code>ศกร.ระดับตำบล</code></p>
          <p>• <strong>ไม่บังคับ (ใส่ภายหลังได้):</strong> <code>สถานะ_AiPass</code>, <code>คะแนน</code>, <code>ใบรับรอง</code>, <code>คอร์ส</code>, <code>บทเรียน</code></p>
        </div>
        <div>
          <label class="block font-medium text-gray-700 mb-1">เลือกไฟล์ Excel รายชื่อนักศึกษา *</label>
          <input id="bulk-students-file" type="file" accept=".xlsx,.xls,.csv" class="w-full text-xs border border-[#EAE4DC] rounded-xl p-2 bg-[#FAF8F5]">
        </div>
        <div>
          <label class="block font-medium text-gray-700 mb-1">กรณีพบชื่อนักศึกษาซ้ำในภาคเรียน ${activeTermCode}:</label>
          <select id="bulk-students-dup-mode" class="w-full px-3 py-2 border border-[#EAE4DC] rounded-xl text-xs bg-white">
            <option value="skip">ข้ามรายชื่อที่ซ้ำ (เพิ่มเฉพาะนักศึกษาใหม่ — แนะนำ)</option>
            <option value="update">อัปเดตทับข้อมูลเดิม (ระดับชั้น/คะแนน/ใบรับรอง/คอร์ส/บทเรียน)</option>
          </select>
        </div>
      </div>
    `,
    confirmButtonText: 'อ่านไฟล์และตรวจสอบรายชื่อ',
    confirmButtonColor: '#E07A5F',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const inp = document.getElementById('bulk-students-file');
      if (!inp || !inp.files || !inp.files.length) {
        Swal.showValidationMessage('กรุณาเลือกไฟล์ Excel รายชื่อนักศึกษาก่อน');
        return false;
      }
      return {
        file: inp.files[0],
        dupMode: document.getElementById('bulk-students-dup-mode')?.value || 'skip'
      };
    }
  });
  if (!formRes) return;

  Swal.fire({ title: 'กำลังอ่านไฟล์และตรวจสอบรายชื่อซ้ำ...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  try {
    const buf = await formRes.file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheetName = wb.SheetNames.find(n => /นักศึกษา|นำเข้า/i.test(n)) || wb.SheetNames[0];
    const rawRows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });

    if (!rawRows.length) {
      Swal.fire('ไม่พบข้อมูลในไฟล์', 'ชีตแรกของไฟล์ Excel ไม่มีแถวรายชื่อนักศึกษา', 'warning');
      return;
    }

    const pick = (row, keys) => {
      for (const k of keys) {
        if (row[k] !== undefined && String(row[k]).trim() !== '') return String(row[k]).trim();
      }
      // fallback: match trimmed key
      const rowKeys = Object.keys(row);
      for (const rk of rowKeys) {
        const cleanRk = rk.trim().toLowerCase();
        for (const k of keys) {
          if (cleanRk === k.toLowerCase() && String(row[rk]).trim() !== '') return String(row[rk]).trim();
        }
      }
      return '';
    };
    const normSub = (s) => String(s || '').replace(/^(ศกร\.ระดับตำบล|ศกร\.ตำบล|สกร\.ตำบล|กศน\.ตำบล|ตำบล|ต\.)\s*/g, '').trim();
    const normUnit = (s) => String(s || '').replace(/^(สกร\.ระดับอำเภอ|สกร\.อำเภอ|กศน\.อำเภอ|อำเภอ|อ\.)\s*/g, '').trim();

    // ดึงรายชื่อนักศึกษาที่มีอยู่แล้วในภาคเรียนนี้เพื่อตรวจซ้ำ
    const { data: existingList } = await fetchAllRows(() => {
      let q = db.from('learners_students').select('student_id, full_name, unit_id, subdistrict_id').eq('academic_term', activeTermCode);
      if (access.isLocked && access.lockedUnitId) q = q.eq('unit_id', parseInt(access.lockedUnitId));
      return q;
    });
    const existingMap = {};
    (existingList || []).forEach(s => {
      const k = `${String(s.full_name || '').trim()}_${s.unit_id}`;
      existingMap[k] = s.student_id;
    });

    const toInsert = [];
    const toUpdate = [];
    const skippedDups = [];
    const warnings = [];
    const seenInFile = new Set();

    rawRows.forEach((row, idx) => {
      const rowNo = idx + 2;
      const fullName = pick(row, ['ชื่อ-สกุล', 'ชื่อ - สกุล', 'ชื่อสกุล', 'ชื่อ-นามสกุล', 'full_name', 'ชื่อนักศึกษา', 'ชื่อ']);
      const levelRaw = pick(row, ['ระดับชั้น', 'ระดับการศึกษา', 'ระดับ', 'education_level', 'ชั้น']);
      const unitRaw = pick(row, ['สกร.ระดับอำเภอ', 'อำเภอ', 'หน่วยงาน', 'unit_code', 'สถานศึกษา', 'สังกัด']);
      const subRaw = pick(row, ['ศกร.ระดับตำบล', 'ตำบล', 'subdistrict_name', 'หน่วยจัดการเรียน', 'ศกร.ตำบล']);
      const aipRaw = pick(row, ['สถานะ_AiPass', 'สถานะ AiPass', 'aipass_status', 'เข้าใช้']);
      const scoreVal = Math.max(0, parseInt(String(pick(row, ['คะแนน', 'aipass_score']) || '0').replace(/,/g, '')) || 0);
      const certsVal = Math.max(0, parseInt(String(pick(row, ['ใบรับรอง', 'aipass_certs']) || '0').replace(/,/g, '')) || 0);
      const coursesVal = Math.max(0, parseInt(String(pick(row, ['คอร์ส', 'aipass_courses']) || '0').replace(/,/g, '')) || 0);
      const lessonsVal = Math.max(0, parseInt(String(pick(row, ['บทเรียน', 'aipass_lessons']) || '0').replace(/,/g, '')) || 0);

      if (!fullName) {
        warnings.push(`แถวที่ ${rowNo}: ข้าม (ไม่มีชื่อ-สกุล)`);
        return;
      }

      const eduLevel = normalizeStudentLevel(levelRaw) || 'ม.ปลาย';
      if (!normalizeStudentLevel(levelRaw)) {
        warnings.push(`แถวที่ ${rowNo} (${fullName}): ไม่ระบุ/ไม่รู้จักระดับชั้น "${levelRaw}" → ตั้งเป็น "ม.ปลาย"`);
      }

      // หา unit_id ตามสิทธิ์
      let unitId = null;
      if (access.isLocked && access.lockedUnitId) {
        unitId = parseInt(access.lockedUnitId);
      } else {
        const cleanU = normUnit(unitRaw);
        const uObj = allUnits.find(u =>
          u.unit_type === 'district' && (
            String(u.unit_code).toLowerCase() === unitRaw.toLowerCase() ||
            normUnit(u.unit_name) === cleanU ||
            u.unit_name.includes(cleanU)
          )
        );
        if (uObj) unitId = uObj.unit_id;
      }
      if (!unitId) {
        warnings.push(`แถวที่ ${rowNo} (${fullName}): ไม่พบ สกร.ระดับอำเภอ "${unitRaw}" (ข้าม)`);
        return;
      }

      // หา subdistrict_id ตามสิทธิ์
      let subId = null;
      if (access.roleLevel === 'subdistrict' && access.lockedSubId) {
        subId = parseInt(access.lockedSubId);
      } else if (subRaw) {
        const cleanS = normSub(subRaw);
        const sObj = allSubdistricts.find(s =>
          s.unit_id === unitId && (normSub(s.subdistrict_name) === cleanS || s.subdistrict_name.includes(cleanS))
        );
        if (sObj) subId = sObj.subdistrict_id;
        else warnings.push(`แถวที่ ${rowNo} (${fullName}): ไม่พบ ศกร.ระดับตำบล "${subRaw}" (บันทึกเป็นไม่ระบุตำบล)`);
      }

      const fileKey = `${fullName}_${unitId}`;
      if (seenInFile.has(fileKey)) {
        skippedDups.push(`${fullName} (ซ้ำภายในไฟล์ Excel)`);
        return;
      }
      seenInFile.add(fileKey);

      const aipassStatus = normalizeImportAipassStatus(aipRaw, scoreVal);
      const isAipReg = aipassStatus === 'registered';
      const doleStatus = aipassStatus === 'foreign_ineligible'
        ? 'registered_gcode_foreign'
        : (aipassStatus === 'under_15' ? 'under_15' : 'not_registered');
      const gemStatus = aipassStatus === 'foreign_ineligible'
        ? 'foreign_ineligible'
        : (aipassStatus === 'under_15'
            ? 'under_15_ineligible'
            : (aipassStatus === 'via_dole_ld'
                ? 'waiting_aipass_account'
                : (isAipReg && scoreVal > 0 ? 'collecting_points' : 'not_registered')));

      const payload = {
        full_name: fullName,
        education_level: eduLevel,
        academic_term: activeTermCode,
        unit_id: unitId,
        subdistrict_id: subId,
        aipass_registered: isAipReg,
        aipass_status: aipassStatus,
        aipass_score: isAipReg ? scoreVal : 0,
        aipass_certs: isAipReg ? certsVal : 0,
        aipass_courses: isAipReg ? coursesVal : 0,
        aipass_lessons: isAipReg ? lessonsVal : 0,
        dole_ld_status: doleStatus,
        dole_consent_status: 'NOT_APPLICABLE',
        dole_missing_consents: [],
        issue_flags: [],
        gemini_ent_status: gemStatus,
        gemini_ent_source: ['under_15', 'foreign_ineligible'].includes(aipassStatus) ? 'not_eligible' : 'dole_ld'
      };

      const existingId = existingMap[fileKey];
      if (existingId) {
        if (formRes.dupMode === 'update') {
          toUpdate.push({ student_id: existingId, payload });
        } else {
          skippedDups.push(fullName);
        }
      } else {
        toInsert.push(payload);
      }
    });

    if (!toInsert.length && !toUpdate.length) {
      Swal.fire({
        icon: 'info',
        title: 'ไม่มีรายชื่อใหม่ที่ต้องนำเข้า',
        html: `<div class="text-left text-xs space-y-2">
          <p>ข้ามรายชื่อซ้ำแล้ว: <strong>${skippedDups.length}</strong> คน</p>
          ${warnings.length ? `<div class="p-2.5 rounded-xl bg-[#FFF9EB] border border-[#FAE5B4] max-h-40 overflow-y-auto">${warnings.slice(0, 20).join('<br>')}</div>` : ''}
        </div>`
      });
      return;
    }

    const confirm = await Swal.fire({
      icon: 'question',
      title: `ยืนยันนำเข้ารายชื่อนักศึกษา ภาคเรียน ${activeTermCode}?`,
      html: `
        <div class="text-left text-xs space-y-2">
          <div class="p-3 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C] space-y-1">
            <p>• เพิ่มนักศึกษาใหม่: <strong>${toInsert.length.toLocaleString()}</strong> คน</p>
            ${toUpdate.length ? `<p>• อัปเดตข้อมูลเดิม: <strong>${toUpdate.length.toLocaleString()}</strong> คน</p>` : ''}
            ${skippedDups.length ? `<p>• ข้ามชื่อที่ซ้ำอยู่แล้ว: <strong>${skippedDups.length.toLocaleString()}</strong> คน</p>` : ''}
          </div>
          ${warnings.length ? `<div class="p-2.5 rounded-xl bg-[#FFF9EB] border border-[#FAE5B4] text-[#855A18] max-h-36 overflow-y-auto"><strong>ข้อสังเกต (${warnings.length} รายการ):</strong><br>${warnings.slice(0, 15).join('<br>')}</div>` : ''}
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: `ยืนยันนำเข้า ${(toInsert.length + toUpdate.length).toLocaleString()} คน`,
      confirmButtonColor: '#E07A5F',
      cancelButtonText: 'ยกเลิก'
    });
    if (!confirm.isConfirmed) return;

    Swal.fire({ title: `กำลังบันทึกรายชื่อนักศึกษา ${(toInsert.length + toUpdate.length).toLocaleString()} คน...`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    const stripSafe = (o) => {
      const c = { ...o };
      delete c.aipass_certs; delete c.aipass_courses;
      return c;
    };

    // แบ่ง Insert ทีละ 200 แถวเพื่อความเสถียรแม้ไฟล์มีหลักพันคน
    for (let i = 0; i < toInsert.length; i += 200) {
      const chunk = toInsert.slice(i, i + 200);
      let { error } = await db.from('learners_students').insert(chunk);
      if (error && /(aipass_certs|aipass_courses)/i.test(error.message)) {
        ({ error } = await db.from('learners_students').insert(chunk.map(stripSafe)));
      }
      if (error) throw error;
    }

    for (const item of toUpdate) {
      let { error } = await db.from('learners_students').update(item.payload).eq('student_id', item.student_id);
      if (error && /(aipass_certs|aipass_courses)/i.test(error.message)) {
        ({ error } = await db.from('learners_students').update(stripSafe(item.payload)).eq('student_id', item.student_id));
      }
      if (error) throw error;
    }

    await writeAuditLog('audit', 'นำเข้ารายชื่อนักศึกษาจาก Excel', `ภาคเรียน ${activeTermCode} เพิ่มใหม่ ${toInsert.length} คน, อัปเดต ${toUpdate.length} คน, ข้ามซ้ำ ${skippedDups.length} คน`);
    await loadStudentRosterForForm();
    await loadGroupReportList('student');
    await loadDashboardData();
    if (!document.getElementById('page-individual').classList.contains('hidden')) await loadIndividualReportPage();

    Swal.fire({
      icon: 'success',
      title: 'นำเข้ารายชื่อนักศึกษาสำเร็จ!',
      html: `<p class="text-sm">เพิ่มใหม่ <strong>${toInsert.length.toLocaleString()}</strong> คน${toUpdate.length ? ` · อัปเดต <strong>${toUpdate.length.toLocaleString()}</strong> คน` : ''}</p><p class="text-xs text-[#6E7B75] mt-1">รายชื่อพร้อมให้เลือกอัปเดตคะแนนในหน้าฟอร์ม และแสดงในตารางรายงานรายบุคคลเรียบร้อยแล้ว</p>`,
      confirmButtonColor: '#3D7A68'
    });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'นำเข้ารายชื่อนักศึกษาไม่สำเร็จ', text: err.message });
  }
}

// ======================== EDIT & DELETE INDIVIDUAL RECORDS (ALL 3 GROUPS) ========================
async function editPersonRecord(groupType, refId) {
  if (!currentUser) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเข้าสู่ระบบ', text: 'กรุณาเข้าสู่ระบบก่อนแก้ไขข้อมูล', confirmButtonColor: '#3D7A68' });
    return;
  }

  const tableMap = { staff: 'users_staff', student: 'learners_students', public: 'learners_public' };
  const readTableMap = { staff: 'v_users_staff_public', student: 'learners_students', public: 'learners_public' };
  const idColMap = { staff: 'staff_id', student: 'student_id', public: 'public_id' };
  const { data: row, error: fetchErr } = await db.from(readTableMap[groupType]).select('*').eq(idColMap[groupType], refId).maybeSingle();
  if (fetchErr || !row) {
    Swal.fire('ไม่พบข้อมูล', 'ไม่สามารถโหลดข้อมูลรายการนี้ได้', 'error');
    return;
  }
  if (!canManagePersonRecord(groupType, row)) {
    Swal.fire({ icon: 'error', title: 'ไม่มีสิทธิ์แก้ไขรายการนี้', text: 'รายการนี้อยู่นอกขอบเขตหน่วยงาน/ตำบลที่บัญชีของคุณรับผิดชอบ' });
    return;
  }

  const subsForUnit = allSubdistricts.filter(s => String(s.unit_id) === String(row.unit_id));
  const subOpts = '<option value="">— ไม่ระบุ / ประจำสำนักงาน —</option>' +
    subsForUnit.map(s => `<option value="${s.subdistrict_id}" ${String(s.subdistrict_id) === String(row.subdistrict_id || '') ? 'selected' : ''}>${s.subdistrict_name}</option>`).join('');

  const effAip = getEffectiveAipassStatus(row);
  const effGem = getEffectiveGeminiStatus(row, groupType);
  const effDole = getEffectiveDoleStatus(row, groupType);
  const esc = (v) => String(v || '').replace(/"/g, '&quot;');

  const extraFieldsHtml = groupType === 'staff'
    ? `<div><label class="block text-gray-600 mb-1">ตำแหน่ง</label><input id="ed-pos" class="w-full px-3 py-2 border rounded-xl" value="${esc(row.position)}"></div>`
    : (groupType === 'student'
        ? `<div><label class="block text-gray-600 mb-1">ระดับชั้น</label>
             <select id="ed-level" class="w-full px-3 py-2 border rounded-xl">
               ${['ประถม', 'ม.ต้น', 'ม.ปลาย', 'ปวช.'].map(lv => `<option value="${lv}" ${row.education_level === lv ? 'selected' : ''}>${lv}</option>`).join('')}
             </select>
           </div>`
        : `<div><label class="block text-gray-600 mb-1">อาชีพ</label><input id="ed-occ" class="w-full px-3 py-2 border rounded-xl" value="${esc(row.occupation_other || row.occupation_type)}"></div>`);

  const doleFieldHtml = groupType !== 'public'
    ? `<div><label class="block text-gray-600 mb-1">สถานะ DOLE LD</label>
         <select id="ed-dole" class="w-full px-3 py-2 border rounded-xl">
           <option value="registered_new" ${effDole === 'registered_new' ? 'selected' : ''}>สมัคร DOLE LD ใหม่ด้วย ThaID แล้ว</option>
           <option value="registered_previously" ${effDole === 'registered_previously' ? 'selected' : ''}>สมัคร DOLE LD เดิมแล้ว</option>
           ${groupType === 'student' ? `<option value="registered_gcode_foreign" ${effDole === 'registered_gcode_foreign' ? 'selected' : ''}>รหัส G-Code (คนต่างด้าว)</option>` : ''}
           <option value="not_registered" ${effDole === 'not_registered' ? 'selected' : ''}>ยังไม่ได้สมัคร DOLE LD</option>
         </select>
       </div>`
    : '';

  const aipOptsHtml = groupType === 'public'
    ? `<option value="registered" ${effAip === 'registered' ? 'selected' : ''}>สมัครและยืนยันตัวตนแล้ว</option>
       <option value="account_unverified" ${effAip === 'account_unverified' ? 'selected' : ''}>สมัครแล้ว รอยืนยันตัวตน</option>
       <option value="not_registered" ${effAip === 'not_registered' ? 'selected' : ''}>ยังไม่ได้สมัคร</option>`
    : `<option value="registered" ${effAip === 'registered' ? 'selected' : ''}>สมัครและยืนยันตัวตน TH AI Passport แล้ว</option>
       <option value="via_dole_ld" ${effAip === 'via_dole_ld' ? 'selected' : ''}>รอเปิดบัญชีผ่าน DOLE LD</option>
       <option value="not_registered" ${effAip === 'not_registered' ? 'selected' : ''}>ยังไม่ได้สมัคร</option>
       ${groupType === 'student' ? `<option value="under_15" ${effAip === 'under_15' ? 'selected' : ''}>อายุต่ำกว่า 15 ปี</option><option value="foreign_ineligible" ${effAip === 'foreign_ineligible' ? 'selected' : ''}>คนต่างด้าว / ไม่มีสัญชาติไทย</option>` : ''}`;

  const { value: edited } = await Swal.fire({
    title: `แก้ไขข้อมูล: ${row.full_name || 'ผู้ใช้งาน'}`,
    width: 600,
    html: `
      <div class="text-left text-xs space-y-2.5">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div><label class="block text-gray-600 mb-1">ชื่อ-สกุล *</label><input id="ed-name" class="w-full px-3 py-2 border rounded-xl" value="${esc(row.full_name)}"></div>
          ${extraFieldsHtml}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div><label class="block text-gray-600 mb-1">ศกร.ระดับตำบล</label><select id="ed-sub" class="w-full px-3 py-2 border rounded-xl" ${currentUser.role === 'subdistrict_admin' ? 'disabled' : ''}>${subOpts}</select></div>
          ${doleFieldHtml}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div><label class="block text-gray-600 mb-1">สถานะ TH AI Passport</label><select id="ed-aip" class="w-full px-3 py-2 border rounded-xl">${aipOptsHtml}</select></div>
          <div><label class="block text-gray-600 mb-1">สถานะ Google Gemini Enterprise</label>
            <select id="ed-gem" class="w-full px-3 py-2 border rounded-xl">
              <option value="active" ${effGem === 'active' ? 'selected' : ''}>ได้รับสิทธิ์และเข้าใช้งานแล้ว</option>
              <option value="pending_activation" ${effGem === 'pending_activation' ? 'selected' : ''}>กดยืนยันรับสิทธิ์แล้ว (รอเข้าใช้งาน)</option>
              <option value="collecting_points" ${effGem === 'collecting_points' ? 'selected' : ''}>กำลังเก็บคะแนนครบ 1,000 คะแนน</option>
              <option value="not_registered" ${!['active', 'pending_activation', 'collecting_points'].includes(effGem) ? 'selected' : ''}>ยังไม่ได้รับสิทธิ์</option>
            </select>
          </div>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
          <div><label class="block text-gray-600 mb-1">คะแนนรวม</label><input id="ed-score" type="number" min="0" class="w-full px-2.5 py-2 border rounded-xl text-right" value="${Number(row.aipass_score || 0)}"></div>
          <div><label class="block text-gray-600 mb-1">ใบรับรอง</label><input id="ed-certs" type="number" min="0" class="w-full px-2.5 py-2 border rounded-xl text-right" value="${Number(row.aipass_certs || 0)}"></div>
          <div><label class="block text-gray-600 mb-1">คอร์ส</label><input id="ed-courses" type="number" min="0" class="w-full px-2.5 py-2 border rounded-xl text-right" value="${Number(row.aipass_courses || 0)}"></div>
          <div><label class="block text-gray-600 mb-1">บทเรียน</label><input id="ed-lessons" type="number" min="0" class="w-full px-2.5 py-2 border rounded-xl text-right" value="${Number(row.aipass_lessons || 0)}"></div>
        </div>
      </div>
    `,
    confirmButtonText: 'บันทึกการแก้ไข',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const full_name = document.getElementById('ed-name').value.trim();
      if (!full_name) { Swal.showValidationMessage('กรุณาระบุชื่อ-สกุล'); return false; }
      const aipass_status = document.getElementById('ed-aip').value;
      const isUsed = aipass_status === 'registered' || (groupType === 'public' && aipass_status === 'account_unverified');
      const subVal = document.getElementById('ed-sub')?.value || '';
      const payload = {
        full_name,
        subdistrict_id: subVal ? parseInt(subVal) : null,
        aipass_registered: isUsed,
        aipass_status,
        gemini_ent_status: aipass_status === 'registered' ? document.getElementById('ed-gem').value : (aipass_status === 'via_dole_ld' ? 'waiting_aipass_account' : (aipass_status === 'under_15' ? 'under_15_ineligible' : (aipass_status === 'foreign_ineligible' ? 'foreign_ineligible' : 'not_registered'))),
        aipass_score: isUsed ? Math.max(0, parseInt(document.getElementById('ed-score').value) || 0) : 0,
        aipass_certs: isUsed ? Math.max(0, parseInt(document.getElementById('ed-certs').value) || 0) : 0,
        aipass_courses: isUsed ? Math.max(0, parseInt(document.getElementById('ed-courses').value) || 0) : 0,
        aipass_lessons: isUsed ? Math.max(0, parseInt(document.getElementById('ed-lessons').value) || 0) : 0
      };
      if (groupType === 'staff') {
        payload.position = document.getElementById('ed-pos').value.trim() || 'บุคลากร';
        payload.dole_ld_status = document.getElementById('ed-dole').value;
        payload.gemini_ent_updated_at = new Date().toISOString();
      } else if (groupType === 'student') {
        payload.education_level = document.getElementById('ed-level').value;
        payload.dole_ld_status = document.getElementById('ed-dole').value;
      } else {
        const occ = document.getElementById('ed-occ').value.trim();
        if (occ) payload.occupation_other = occ;
      }
      return payload;
    }
  });
  if (!edited) return;

  Swal.fire({ title: 'กำลังบันทึกการแก้ไข...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  let { error: updErr } = await db.from(tableMap[groupType]).update(edited).eq(idColMap[groupType], refId);
  if (updErr && /(aipass_certs|aipass_courses)/i.test(updErr.message)) {
    const fallback = { ...edited }; delete fallback.aipass_certs; delete fallback.aipass_courses;
    ({ error: updErr } = await db.from(tableMap[groupType]).update(fallback).eq(idColMap[groupType], refId));
  }
  if (updErr) {
    Swal.fire({ icon: 'error', title: 'แก้ไขไม่สำเร็จ', text: updErr.message });
    return;
  }

  await writeAuditLog('audit', `แก้ไขข้อมูลรายบุคคล (${groupType})`, `แก้ไข ${edited.full_name} (ID: ${refId})`);
  await loadDashboardData();
  if (!document.getElementById('page-individual').classList.contains('hidden')) await loadIndividualReportPage();
  if (!document.getElementById(`page-form-${groupType}`).classList.contains('hidden')) {
    await loadGroupReportList(groupType);
    if (groupType === 'staff') await loadStaffRosterForForm();
    if (groupType === 'student') await loadStudentRosterForForm();
  }
  Swal.fire({ icon: 'success', title: 'บันทึกการแก้ไขเรียบร้อยแล้ว!', timer: 1300, showConfirmButton: false });
}

async function deletePersonRecord(groupType, refId) {
  if (!currentUser || currentUser.role === 'staff') return;
  const tableMap = { staff: 'users_staff', student: 'learners_students', public: 'learners_public' };
  const readTableMap = { staff: 'v_users_staff_public', student: 'learners_students', public: 'learners_public' };
  const idColMap = { staff: 'staff_id', student: 'student_id', public: 'public_id' };
  const { data: row } = await db.from(readTableMap[groupType]).select('*').eq(idColMap[groupType], refId).maybeSingle();
  if (!row || !canDeletePersonRecord(groupType, row)) {
    Swal.fire({ icon: 'error', title: 'ไม่มีสิทธิ์ลบรายการนี้', text: 'รายการนี้อยู่นอกขอบเขตพื้นที่ที่คุณดูแล' });
    return;
  }

  const labelMap = { staff: 'บุคลากร (ปิดใช้งานบัญชี)', student: 'นักศึกษา', public: 'ประชาชน' };
  const confirm = await Swal.fire({
    icon: 'warning',
    title: `ยืนยันลบข้อมูล${labelMap[groupType]}?`,
    html: `<p class="text-sm">ต้องการลบ <strong>${row.full_name || 'รายการนี้'}</strong> ออกจากรายงานหรือไม่?</p><p class="text-xs text-[#B55039] mt-1">${groupType === 'staff' ? 'ระบบจะปิดสถานะใช้งาน (is_active = false) และซ่อนจากตารางรายงานทั้งหมด' : 'ระบบจะลบข้อมูลและประวัติการเรียนที่ผูกกับรายชื่อนี้ทั้งหมด'}</p>`,
    showCancelButton: true,
    confirmButtonText: 'ยืนยันลบข้อมูล',
    confirmButtonColor: '#E07A5F',
    cancelButtonText: 'ยกเลิก'
  });
  if (!confirm.isConfirmed) return;

  Swal.fire({ title: 'กำลังลบข้อมูล...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    if (groupType === 'staff') {
      const { error } = await db.from('users_staff').update({ is_active: false }).eq('staff_id', refId);
      if (error) throw error;
    } else {
      const types = groupType === 'student'
        ? ['student_primary', 'student_junior', 'student_senior', 'student_vocational']
        : ['public'];
      await db.from('learning_records').delete().in('learner_type', types).eq('learner_ref_id', refId);
      const { error } = await db.from(tableMap[groupType]).delete().eq(idColMap[groupType], refId);
      if (error) throw error;
    }

    await writeAuditLog('audit', `ลบข้อมูลรายบุคคล (${groupType})`, `ลบ ${row.full_name} (ID: ${refId})`);
    await loadDashboardData();
    if (!document.getElementById('page-individual').classList.contains('hidden')) await loadIndividualReportPage();
    if (!document.getElementById(`page-form-${groupType}`).classList.contains('hidden')) {
      await loadGroupReportList(groupType);
      if (groupType === 'staff') await loadStaffRosterForForm();
      if (groupType === 'student') await loadStudentRosterForForm();
    }
    Swal.fire({ icon: 'success', title: 'ลบข้อมูลเรียบร้อยแล้ว', timer: 1200, showConfirmButton: false });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'ลบข้อมูลไม่สำเร็จ', text: err.message });
  }
}


// =====================================================================
// PHASE 5: AUDIT LOGS (PDPA), DATABASE BACKUP (EXCEL / JSON) & KEEP-ALIVE HEALTH
// =====================================================================
let auditBackupState = {
  logs: [],
  filtered: [],
  limit: 100
};

const BACKUP_TABLES_SCHEMA = [
  { table: 'academic_terms', sheet: '01_ภาคเรียน', orderCol: 'term_id', maskPwd: false },
  { table: 'reporting_rounds', sheet: '02_รอบรายงาน', orderCol: 'round_id', maskPwd: false },
  { table: 'master_units', sheet: '03_หน่วยงาน9แห่ง', orderCol: 'unit_code', maskPwd: false },
  { table: 'master_subdistricts', sheet: '04_ศกร_ระดับตำบล', orderCol: 'subdistrict_id', maskPwd: false },
  { table: 'master_courses', sheet: '05_หลักสูตร', orderCol: 'course_order', maskPwd: false },
  { table: 'master_options', sheet: '06_ตัวเลือกมาตรฐาน', orderCol: 'sort_order', maskPwd: false },
  { table: 'users_staff', readTable: 'v_users_staff_public', sheet: '07_บัญชีและบุคลากร', orderCol: 'staff_id', maskPwd: true },
  { table: 'learners_students', sheet: '08_นักศึกษา', orderCol: 'student_id', maskPwd: false },
  { table: 'learners_public', sheet: '09_ประชาชน', orderCol: 'public_id', maskPwd: false },
  { table: 'learning_records', sheet: '10_ประวัติการเรียน', orderCol: 'record_id', maskPwd: false },
  { table: 'district_student_quotas', sheet: '11_เป้านักศึกษาอำเภอ', orderCol: 'quota_id', maskPwd: false },
  { table: 'subdistrict_student_quotas', sheet: '12_เป้านักศึกษาตำบล', orderCol: 'sub_quota_id', maskPwd: false },
  { table: 'unit_report_submissions', sheet: '13_สถานะตรวจรับรอง', orderCol: 'submission_id', maskPwd: false },
  { table: 'system_logs_and_tickets', sheet: '14_AuditLogs', orderCol: 'created_at', desc: true, maskPwd: false }
];

async function loadAuditBackupPage() {
  if (!currentUser || currentUser.role !== 'super_admin') {
    Swal.fire({ icon: 'warning', title: 'สงวนสิทธิ์เฉพาะแอดมินจังหวัด', text: 'ประวัติการใช้งานระบบ (Audit Logs) และสำรองฐานข้อมูลแสดงเฉพาะสิทธิ์แอดมินจังหวัดลำพูนเท่านั้น', confirmButtonColor: '#3D7A68' });
    switchPage('dashboard');
    return;
  }

  const isSuper = currentUser.role === 'super_admin';
  const btnFullXl = document.getElementById('btnFullBackupExcel');
  const btnFullJson = document.getElementById('btnFullBackupJson');
  const btnDistXl = document.getElementById('btnDistrictBackupExcel');
  const descEl = document.getElementById('ab-backup-scope-desc');

  if (btnFullXl) btnFullXl.classList.toggle('hidden', !isSuper);
  if (btnFullJson) btnFullJson.classList.toggle('hidden', !isSuper);
  if (btnDistXl) btnDistXl.classList.toggle('hidden', isSuper);
  if (descEl && !isSuper) {
    const ownU = allUnits.find(u => u.unit_id === currentUser.unit_id);
    descEl.textContent = `สิทธิ์แอดมินอำเภอ: สำรองข้อมูลและตรวจสอบประวัติการใช้งานเฉพาะ ${ownU ? ownU.unit_name : 'อำเภอของตนเอง'}`;
  }

  // ตั้งค่า Dropdown หน่วยงานในตัวกรอง Audit Logs
  const uSel = document.getElementById('ab-unit-filter');
  if (uSel) {
    if (isSuper) {
      const prev = uSel.value;
      uSel.innerHTML = '<option value="">ทุกหน่วยงาน (9 แห่ง + ระบบกลาง)</option>' +
        allUnits.map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('') +
        '<option value="__sys__">ระบบกลาง / ไม่ระบุหน่วยงาน</option>';
      uSel.value = prev;
      uSel.disabled = false;
    } else {
      const ownU = allUnits.find(u => u.unit_id === currentUser.unit_id);
      uSel.innerHTML = ownU
        ? `<option value="${ownU.unit_id}">${ownU.unit_name}</option>`
        : '<option value="">อำเภอของตนเอง</option>';
      uSel.value = currentUser.unit_id || '';
      uSel.disabled = true;
    }
  }

  try {
    const t0 = performance.now();
    const countQuery = (tbl) => {
      let q = db.from(tbl).select('*', { count: 'exact', head: true });
      if (!isSuper && currentUser.unit_id) q = q.eq('unit_id', currentUser.unit_id);
      return q;
    };

    const [cStf, cStu, cPub, cRec, logsRes] = await Promise.all([
      countQuery('v_users_staff_public'),
      countQuery('learners_students'),
      countQuery('learners_public'),
      countQuery('learning_records'),
      fetchAllRows(() => {
        let q = db.from('system_logs_and_tickets').select('*').order('created_at', { ascending: false });
        if (!isSuper && currentUser.unit_id) q = q.eq('unit_id', currentUser.unit_id);
        return q;
      }, 1000)
    ]);
    const latencyMs = Math.round(performance.now() - t0);

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('ab-cnt-staff', Number(cStf.count || 0).toLocaleString());
    setTxt('ab-cnt-student', Number(cStu.count || 0).toLocaleString());
    setTxt('ab-cnt-public', Number(cPub.count || 0).toLocaleString());
    setTxt('ab-cnt-records', Number(cRec.count || 0).toLocaleString());
    setTxt('ab-ping-latency', `เชื่อมต่อปกติ (${latencyMs} ms)`);

    const logs = logsRes.data || [];
    auditBackupState.logs = logs;
    auditBackupState.limit = 100;

    // หาประวัติ Backup ล่าสุด และ Keep-Alive ล่าสุด
    const lastBackup = logs.find(l => l.log_type === 'backup');
    const lastKeepAlive = logs.find(l => l.log_type === 'keepalive');
    const fmtDate = (iso) => iso ? new Date(iso).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '-';

    setTxt('ab-last-backup', lastBackup ? fmtDate(lastBackup.created_at) : 'ยังไม่มีประวัติสำรอง');
    setTxt('ab-last-keepalive', lastKeepAlive ? `ออนไลน์ (${fmtDate(lastKeepAlive.created_at)})` : 'ยังไม่พบสัญญาณ Ping');

    // KPI 4 ช่อง
    const todayStr = new Date().toLocaleDateString('en-CA');
    const todayCnt = logs.filter(l => l.created_at && new Date(l.created_at).toLocaleDateString('en-CA') === todayStr).length;
    const pwdCnt = logs.filter(l => l.log_type === 'pwd_reset' || /รหัสผ่าน/.test(l.action_title || '')).length;
    const editDelCnt = logs.filter(l => /(แก้ไข|ลบ)/.test(l.action_title || '')).length;

    setTxt('ab-kpi-total', logs.length.toLocaleString());
    setTxt('ab-kpi-today', todayCnt.toLocaleString());
    setTxt('ab-kpi-pwd', pwdCnt.toLocaleString());
    setTxt('ab-kpi-editdel', editDelCnt.toLocaleString());

    renderAuditLogsTable();
    lucide.createIcons();
  } catch (err) {
    console.error('Load Audit & Backup page error:', err);
    Swal.fire({ icon: 'error', title: 'โหลดข้อมูลไม่สำเร็จ', text: err.message });
  }
}

function getAuditLogTypeBadge(logType, actionTitle = '') {
  if (logType === 'keepalive') {
    return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EEFAF5] text-[#277358] border border-[#C6ECDC]">Keep-Alive</span>';
  }
  if (logType === 'backup') {
    return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F5F1FF] text-[#6649AD] border border-[#DFD4FC]">สำรองข้อมูล</span>';
  }
  if (logType === 'pwd_reset' || /รหัสผ่าน/.test(actionTitle)) {
    return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FFF9EB] text-[#A87010] border border-[#FAE5B4]">รหัสผ่าน</span>';
  }
  if (/ลบ/.test(actionTitle)) {
    return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FFF2EE] text-[#B55039] border border-[#FBD8CE]">ลบข้อมูล</span>';
  }
  if (/นำเข้า/.test(actionTitle)) {
    return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F0F7FF] text-[#3568A3] border border-[#D4E6FF]">นำเข้า Excel</span>';
  }
  return '<span class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#FAF8F5] text-[#4A5550] border border-[#EAE4DC]">Audit</span>';
}

function renderAuditLogsTable() {
  const kw = (document.getElementById('ab-search')?.value || '').toLowerCase().trim();
  const typeVal = document.getElementById('ab-type-filter')?.value || '';
  const unitVal = document.getElementById('ab-unit-filter')?.value || '';
  const rangeVal = document.getElementById('ab-range-filter')?.value || 'all';

  const now = Date.now();
  const todayStr = new Date().toLocaleDateString('en-CA');
  const unitMap = {};
  allUnits.forEach(u => { unitMap[u.unit_id] = u.unit_name; });

  const filtered = (auditBackupState.logs || []).filter(l => {
    if (typeVal && l.log_type !== typeVal) return false;
    if (unitVal) {
      if (unitVal === '__sys__') { if (l.unit_id) return false; }
      else if (String(l.unit_id || '') !== String(unitVal)) return false;
    }
    if (rangeVal !== 'all' && l.created_at) {
      const dt = new Date(l.created_at);
      if (rangeVal === 'today' && dt.toLocaleDateString('en-CA') !== todayStr) return false;
      if (rangeVal === '7d' && (now - dt.getTime()) > 7 * 86400000) return false;
      if (rangeVal === '30d' && (now - dt.getTime()) > 30 * 86400000) return false;
    }
    if (kw) {
      const uName = unitMap[l.unit_id] || '';
      const hay = `${l.actor_username || ''} ${l.actor_name || ''} ${l.action_title || ''} ${l.details || ''} ${uName}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  auditBackupState.filtered = filtered;

  const tbody = document.getElementById('auditLogsTableBody');
  const pagBar = document.getElementById('ab-pagination-bar');
  const showInfo = document.getElementById('ab-showing-info');
  if (!tbody) return;

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center py-8 text-[#6E7B75]">ไม่พบประวัติการใช้งานที่ตรงกับเงื่อนไขการค้นหา</td></tr>';
    if (pagBar) pagBar.classList.add('hidden');
    return;
  }

  const visible = filtered.slice(0, auditBackupState.limit);
  tbody.innerHTML = visible.map(l => {
    const dtTxt = l.created_at
      ? new Date(l.created_at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'medium' })
      : '-';
    const uName = l.unit_id ? (unitMap[l.unit_id] || `Unit #${l.unit_id}`) : 'ระบบกลาง / จังหวัด';
    return `
      <tr class="hover:bg-[#FAF8F5] align-top">
        <td class="px-3 py-2.5 text-[11px] text-[#6E7B75] whitespace-nowrap tabular-nums">${dtTxt}</td>
        <td class="px-3 py-2.5 text-center whitespace-nowrap">${getAuditLogTypeBadge(l.log_type, l.action_title)}</td>
        <td class="px-3 py-2.5">
          <p class="font-medium text-[#2F3633]">${l.actor_name || '-'}</p>
          <p class="text-[10px] font-mono text-[#6E7B75]">${l.actor_username || '-'}</p>
        </td>
        <td class="px-3 py-2.5 text-[11px] text-[#4A5550]">${uName}</td>
        <td class="px-3 py-2.5 font-semibold text-[#2C5C4E]">${l.action_title || '-'}</td>
        <td class="px-3 py-2.5 text-[11px] text-[#4A5550] leading-relaxed">${l.details || '-'}</td>
      </tr>
    `;
  }).join('');

  if (pagBar && showInfo) {
    const hasMore = filtered.length > visible.length;
    pagBar.classList.toggle('hidden', !hasMore);
    showInfo.textContent = `กำลังแสดง ${visible.length.toLocaleString()} จากทั้งหมด ${filtered.length.toLocaleString()} รายการ`;
  }
}

function loadMoreAuditLogs(addCount) {
  auditBackupState.limit += addCount;
  renderAuditLogsTable();
}

function exportAuditLogsExcel() {
  if (!currentUser || currentUser.role !== 'super_admin') return;
  const list = auditBackupState.filtered || [];
  if (!list.length) {
    Swal.fire('ไม่พบข้อมูล', 'ไม่มีรายการประวัติการใช้งานสำหรับส่งออก', 'info');
    return;
  }
  const unitMap = {};
  allUnits.forEach(u => { unitMap[u.unit_id] = u.unit_name; });

  const rows = list.map((l, i) => ({
    'ลำดับ': i + 1,
    'วัน-เวลา': l.created_at ? new Date(l.created_at).toLocaleString('th-TH') : '-',
    'ประเภท': l.log_type || '-',
    'Username': l.actor_username || '-',
    'ผู้ดำเนินการ': l.actor_name || '-',
    'หน่วยงาน': l.unit_id ? (unitMap[l.unit_id] || '') : 'ระบบกลาง',
    'กิจกรรม': l.action_title || '-',
    'รายละเอียด': l.details || '-'
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [{ wch: 7 }, { wch: 22 }, { wch: 12 }, { wch: 16 }, { wch: 30 }, { wch: 26 }, { wch: 28 }, { wch: 52 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Audit_Logs');
  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `AuditLogs_AiPass_ลำพูน_${stamp}.xlsx`);
}

async function testSupabaseConnectionPing() {
  Swal.fire({ title: 'กำลังทดสอบเชื่อมต่อฐานข้อมูล Supabase...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  const t0 = performance.now();
  try {
    const { data, error } = await db.from('academic_terms').select('term_id, term_code').limit(1);
    if (error) throw error;
    const ms = Math.round(performance.now() - t0);
    await writeAuditLog('keepalive', 'ทดสอบเชื่อมต่อ Supabase (Manual Ping)', `ตอบสนองปกติใน ${ms} ms`);
    await loadAuditBackupPage();
    Swal.fire({
      icon: 'success',
      title: 'ฐานข้อมูล Supabase ออนไลน์ปกติ!',
      html: `<p class="text-sm">เวลาตอบสนอง: <strong>${ms} ms</strong></p><p class="text-xs text-[#6E7B75] mt-1">บันทึกสัญญาณ Keep-Alive ลงในประวัติการใช้งานแล้ว</p>`,
      confirmButtonColor: '#3D7A68'
    });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'เชื่อมต่อไม่สำเร็จ', text: err.message });
  }
}

function sanitizeRowForExcel(row, maskPwd = false) {
  const out = {};
  Object.entries(row || {}).forEach(([k, v]) => {
    if (maskPwd && k === 'password_hash') {
      out[k] = '[PROTECTED]';
    } else if (v !== null && typeof v === 'object') {
      out[k] = JSON.stringify(v);
    } else {
      out[k] = v;
    }
  });
  return out;
}

async function fetchAllBackupTables(includePasswords = false) {
  const result = {};
  let totalRows = 0;
  for (let i = 0; i < BACKUP_TABLES_SCHEMA.length; i++) {
    const meta = BACKUP_TABLES_SCHEMA[i];
    const el = document.getElementById('backup-progress-text');
    if (el) el.textContent = `กำลังดึงตาราง ${i + 1}/${BACKUP_TABLES_SCHEMA.length}: ${meta.table}...`;
    const { data, error } = await fetchAllRows(() => {
      let q = db.from(meta.readTable || meta.table).select('*');
      if (meta.orderCol) q = q.order(meta.orderCol, { ascending: !meta.desc });
      return q;
    }, 1000);
    const rows = error ? [] : (data || []);
    result[meta.table] = rows.map(r => {
      if (meta.maskPwd && !includePasswords) {
        return { ...r, password_hash: '[PROTECTED]' };
      }
      return r;
    });
    totalRows += rows.length;
  }
  return { tables: result, totalRows };
}

async function runFullDatabaseBackupExcel() {
  if (!currentUser || currentUser.role !== 'super_admin') return;
  Swal.fire({
    title: 'กำลังสำรองฐานข้อมูลทั้งหมดลง Excel...',
    html: '<p id="backup-progress-text" class="text-xs text-[#6E7B75]">กำลังเตรียมดึงข้อมูลครบทุกตาราง...</p>',
    allowOutsideClick: false,
    didOpen: () => Swal.showLoading()
  });

  try {
    const { tables, totalRows } = await fetchAllBackupTables(false);
    const wb = XLSX.utils.book_new();

    // ชีตที่ 0: สรุปการสำรองข้อมูล
    const summaryRows = BACKUP_TABLES_SCHEMA.map((m, i) => ({
      'ลำดับ': i + 1,
      'ชื่อชีต': m.sheet,
      'ชื่อตารางฐานข้อมูล': m.table,
      'จำนวนแถวที่สำรอง': (tables[m.table] || []).length
    }));
    summaryRows.push({ 'ลำดับ': '', 'ชื่อชีต': 'รวมทั้งสิ้น', 'ชื่อตารางฐานข้อมูล': `${BACKUP_TABLES_SCHEMA.length} ตาราง`, 'จำนวนแถวที่สำรอง': totalRows });
    const wsSum = XLSX.utils.json_to_sheet(summaryRows);
    wsSum['!cols'] = [{ wch: 8 }, { wch: 24 }, { wch: 28 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, wsSum, '00_สรุปสำรองข้อมูล');

    BACKUP_TABLES_SCHEMA.forEach(m => {
      const rows = (tables[m.table] || []).map(r => sanitizeRowForExcel(r, m.maskPwd));
      const ws = rows.length
        ? XLSX.utils.json_to_sheet(rows)
        : XLSX.utils.aoa_to_sheet([['(ไม่มีข้อมูลในตารางนี้)']]);
      XLSX.utils.book_append_sheet(wb, ws, m.sheet.slice(0, 31));
    });

    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const fname = `Backup_AiPass_Lamphun_Full_${stamp}.xlsx`;
    XLSX.writeFile(wb, fname);

    await writeAuditLog('backup', 'สำรองฐานข้อมูลทั้งหมด (Excel)', `สำรองครบ ${BACKUP_TABLES_SCHEMA.length} ตาราง รวม ${totalRows.toLocaleString()} แถว (${fname})`);
    await loadAuditBackupPage();

    Swal.fire({
      icon: 'success',
      title: 'สำรองฐานข้อมูล Excel สำเร็จ!',
      html: `<p class="text-sm">ดาวน์โหลดไฟล์ <strong>${fname}</strong> เรียบร้อยแล้ว</p><p class="text-xs text-[#6E7B75] mt-1">ครบทั้ง ${BACKUP_TABLES_SCHEMA.length} ตาราง (รวม ${totalRows.toLocaleString()} แถว · ปกปิดรหัสผ่านตามหลัก PDPA)</p>`,
      confirmButtonColor: '#3D7A68'
    });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'สำรองฐานข้อมูลไม่สำเร็จ', text: err.message });
  }
}

async function runFullDatabaseBackupJson() {
  if (!currentUser || currentUser.role !== 'super_admin') return;
  const confirm = await Swal.fire({
    icon: 'question',
    title: 'สำรองฐานข้อมูลแบบ JSON Snapshot?',
    html: `
      <div class="text-left text-xs space-y-2.5">
        <p>ไฟล์ <code>.json</code> ใช้สำหรับเก็บสำรองเพื่อกู้คืนฐานข้อมูลครบทั้ง 14 ตาราง</p>
        <div class="p-2.5 rounded-xl bg-[#EEFAF5] border border-[#C6ECDC] text-[#1B4E3C]">
          🔒 <strong>มาตรฐานความปลอดภัย PDPA (Phase 5.3):</strong> ระบบล็อกซ่อนคอลัมน์รหัสผ่าน (<code>password_hash</code>) ที่ระดับฐานข้อมูลอัตโนมัติ ไฟล์สำรองจะไม่เปิดเผยรหัสผ่านของผู้ใช้งาน
        </div>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: 'เริ่มสำรองไฟล์ JSON',
    confirmButtonColor: '#6649AD',
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => ({ includePwd: false })
  });
  if (!confirm.isConfirmed) return;

  Swal.fire({
    title: 'กำลังสร้างไฟล์ JSON Snapshot...',
    html: '<p id="backup-progress-text" class="text-xs text-[#6E7B75]">กำลังดึงข้อมูลจาก Supabase...</p>',
    allowOutsideClick: false,
    didOpen: () => Swal.showLoading()
  });

  try {
    const incPwd = !!confirm.value?.includePwd;
    const { tables, totalRows } = await fetchAllBackupTables(incPwd);
    const snapshot = {
      app: 'AiPass Lamphun',
      version: '5.12',
      exported_at: new Date().toISOString(),
      exported_by: currentUser.username,
      active_term: activeTermCode,
      passwords_included: incPwd,
      total_tables: BACKUP_TABLES_SCHEMA.length,
      total_rows: totalRows,
      tables
    };

    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const fname = `Backup_AiPass_Lamphun_Snapshot_${stamp}.json`;
    const a = document.createElement('a');
    a.href = url;
    a.download = fname;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    await writeAuditLog('backup', 'สำรองฐานข้อมูลทั้งหมด (JSON Snapshot)', `สำรองครบ ${BACKUP_TABLES_SCHEMA.length} ตาราง รวม ${totalRows.toLocaleString()} แถว (includePwd=${incPwd})`);
    await loadAuditBackupPage();

    Swal.fire({
      icon: 'success',
      title: 'สำรองไฟล์ JSON Snapshot สำเร็จ!',
      text: `ดาวน์โหลด ${fname} รวม ${totalRows.toLocaleString()} แถวเรียบร้อยแล้ว`,
      confirmButtonColor: '#3D7A68'
    });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'สำรองไฟล์ JSON ไม่สำเร็จ', text: err.message });
  }
}

async function runDistrictScopedBackupExcel() {
  if (!currentUser || currentUser.role !== 'super_admin') return;
  const uid = parseInt(currentUser.unit_id);
  const ownUnit = allUnits.find(u => u.unit_id === uid);
  const unitSlug = ownUnit ? (ownUnit.unit_code || ownUnit.unit_name) : `unit_${uid}`;

  Swal.fire({ title: 'กำลังสำรองข้อมูลเฉพาะอำเภอลง Excel...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
  try {
    const scopedSpecs = [
      { table: 'users_staff', readTable: 'v_users_staff_public', sheet: '01_บุคลากร', maskPwd: true, orderCol: 'staff_id' },
      { table: 'learners_students', sheet: '02_นักศึกษา', maskPwd: false, orderCol: 'student_id' },
      { table: 'learners_public', sheet: '03_ประชาชน', maskPwd: false, orderCol: 'public_id' },
      { table: 'learning_records', sheet: '04_ประวัติการเรียน', maskPwd: false, orderCol: 'record_id' },
      { table: 'subdistrict_student_quotas', sheet: '05_ยอดจัดสรรตำบล', maskPwd: false, orderCol: 'sub_quota_id' },
      { table: 'unit_report_submissions', sheet: '06_สถานะตรวจรับรอง', maskPwd: false, orderCol: 'submission_id' },
      { table: 'system_logs_and_tickets', sheet: '07_AuditLogs', maskPwd: false, orderCol: 'created_at', desc: true }
    ];

    const wb = XLSX.utils.book_new();
    let totalRows = 0;
    for (const sp of scopedSpecs) {
      const { data } = await fetchAllRows(() =>
        db.from(sp.readTable || sp.table).select('*').eq('unit_id', uid).order(sp.orderCol, { ascending: !sp.desc })
      , 1000);
      const rows = (data || []).map(r => sanitizeRowForExcel(r, sp.maskPwd));
      totalRows += rows.length;
      const ws = rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([['(ไม่มีข้อมูล)']]);
      XLSX.utils.book_append_sheet(wb, ws, sp.sheet);
    }

    const stamp = new Date().toISOString().slice(0, 10);
    const fname = `Backup_AiPass_${unitSlug}_${stamp}.xlsx`;
    XLSX.writeFile(wb, fname);

    await writeAuditLog('backup', 'สำรองข้อมูลระดับอำเภอ (Excel)', `สำรองข้อมูล ${ownUnit ? ownUnit.unit_name : unitSlug} รวม ${totalRows.toLocaleString()} แถว`);
    await loadAuditBackupPage();

    Swal.fire({ icon: 'success', title: 'สำรองข้อมูลอำเภอสำเร็จ!', text: `ดาวน์โหลด ${fname} รวม ${totalRows.toLocaleString()} แถวเรียบร้อยแล้ว`, confirmButtonColor: '#3D7A68' });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'สำรองข้อมูลไม่สำเร็จ', text: err.message });
  }
}
