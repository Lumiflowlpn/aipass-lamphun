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
let manageUsersList = [];
let portfolioStaffList = [];
let districtVerifyCache = { unitId: null, canSubmit: false, rows: [], totalStats: {} };

document.addEventListener('DOMContentLoaded', async () => {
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
    await db.from('system_logs_and_tickets').insert([{
      log_type: logType,
      actor_username: currentUser ? currentUser.username : 'public',
      actor_name: currentUser ? currentUser.full_name : 'ผู้ใช้งานทั่วไป',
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

function switchPage(pageId) {
  document.querySelectorAll('.page-section').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
  const target = document.getElementById(`page-${pageId}`);
  const nav = document.getElementById(`nav-${pageId}`);
  if (target) target.classList.remove('hidden');
  if (nav) nav.classList.add('active');

  document.getElementById('sidebar').classList.add('-translate-x-full');
  document.getElementById('sidebarOverlay').classList.add('hidden');

  if (pageId === 'dashboard') loadDashboardData();
  if (pageId === 'infographic') loadInfographicPage();
  if (pageId === 'aipass9-info') loadAiPass9InfoPage();
  if (pageId === 'directive') loadDirectivePage();
  if (pageId === 'verification') loadVerificationPage();
  if (pageId === 'portfolio') loadPortfolioStaffList();
  if (pageId === 'graduates') loadGraduatesTable();
  if (pageId === 'quotas') loadQuotaManagement();
  if (pageId === 'courses') renderCourseCatalogTable();
  if (pageId === 'users') loadUsersManagement();
  if (pageId === 'form-staff') { evaluateDualTrackForm('staff'); loadGroupReportList('staff'); }
  if (pageId === 'form-student') { evaluateDualTrackForm('student'); loadGroupReportList('student'); }
  if (pageId === 'form-public') { evaluatePublicTrackForm(); loadGroupReportList('public'); }
  lucide.createIcons();
}

// ======================== LOGIN, CHANGE PASSWORD & RBAC ========================
function restoreSession() {
  try {
    const saved = localStorage.getItem('aipass_lpn_user');
    if (saved) currentUser = JSON.parse(saved);
  } catch (e) { currentUser = null; }
  applyRoleUI();
}

function applyRoleUI() {
  const isLoggedIn = !!currentUser;
  const isSuper = currentUser && currentUser.role === 'super_admin';
  const isDistrict = currentUser && currentUser.role === 'district_admin';

  document.getElementById('authUserBox').classList.toggle('hidden', !isLoggedIn);
  document.getElementById('authGuestBox').classList.toggle('hidden', isLoggedIn);
  document.getElementById('mobileAuthBtn').textContent = isLoggedIn ? currentUser.username : 'เข้าสู่ระบบ';

  if (isLoggedIn) {
    document.getElementById('authName').textContent = currentUser.full_name;
    const roleLabelMap = {
      super_admin: 'แอดมินจังหวัดลำพูน',
      district_admin: 'แอดมินระดับอำเภอ',
      subdistrict_admin: 'ผู้ดูแล ศกร.ระดับตำบล',
      staff: 'บุคลากร'
    };
    document.getElementById('authRoleBadge').textContent = roleLabelMap[currentUser.role] || currentUser.role;
    document.getElementById('authAvatar').textContent = (currentUser.full_name || 'U').charAt(0);

    const sfName = document.getElementById('staff_full_name');
    const sfPos = document.getElementById('staff_position');
    const sfUnit = document.getElementById('staff_unit_id');
    if (sfName && !sfName.value) sfName.value = currentUser.full_name || '';
    if (sfPos && !sfPos.value) sfPos.value = currentUser.position || '';
    if (sfUnit && currentUser.unit_id) {
      sfUnit.value = currentUser.unit_id;
      populateSubdistricts('staff_unit_id', 'staff_subdistrict_id', false);
    }
  }

  document.getElementById('btnAddTerm').classList.toggle('hidden', !isSuper);
  document.getElementById('btnSaveProvinceQuotas').classList.toggle('hidden', !isSuper);
  document.getElementById('btnAddCourse').classList.toggle('hidden', !isSuper);
  const btnTargets = document.getElementById('btnEditStaffTargets');
  if (btnTargets) btnTargets.classList.toggle('hidden', !isSuper);
  const btnTargetsInfo = document.getElementById('btnEditStaffTargetsInfo');
  if (btnTargetsInfo) btnTargetsInfo.classList.toggle('hidden', !isSuper);
  document.getElementById('btnSaveSubdistrictQuotas').classList.toggle('hidden', !(isSuper || isDistrict));
  document.getElementById('quotaAuthNotice').classList.toggle('hidden', isSuper || isDistrict);
  document.getElementById('verifyAuthNotice').classList.toggle('hidden', isLoggedIn);
  document.getElementById('nav-users').classList.toggle('hidden', !(isSuper || isDistrict));
}

async function openLoginModal() {
  const { value: creds } = await Swal.fire({
    title: 'เข้าสู่ระบบ AiPass ลำพูน',
    html: `
      <div class="text-left space-y-3 text-sm">
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">ชื่อผู้ใช้งาน (Username)</label>
          <input id="swal-username" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="เช่น admin_lpn, admin_5101 หรือ t510101">
        </div>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">รหัสผ่าน (Password)</label>
          <input id="swal-password" type="password" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="กรอกรหัสผ่าน">
        </div>
        <p class="text-[11px] text-gray-500">แอดมินจังหวัด: <code>admin_lpn</code> | อำเภอ: <code>admin_5101</code>–<code>5108</code> | ตำบล: <code>t510101</code>...</p>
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

  const { data: user, error } = await db
    .from('users_staff')
    .select('*')
    .eq('username', creds.username)
    .eq('is_active', true)
    .maybeSingle();

  if (error || !user || user.password_hash !== creds.password) {
    Swal.fire({ icon: 'error', title: 'เข้าสู่ระบบไม่สำเร็จ', text: 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง', confirmButtonColor: '#E07A5F' });
    return;
  }

  currentUser = user;
  localStorage.setItem('aipass_lpn_user', JSON.stringify(user));
  await db.from('users_staff').update({ last_login_at: new Date().toISOString() }).eq('staff_id', user.staff_id);
  await writeAuditLog('audit', 'เข้าสู่ระบบ', `ผู้ใช้ ${user.username} เข้าสู่ระบบสำเร็จ`);

  applyRoleUI();
  populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);

  if (user.must_change_pwd) {
    await Swal.fire({
      icon: 'info',
      title: 'กรุณาเปลี่ยนรหัสผ่านเริ่มต้น',
      text: 'เพื่อความปลอดภัยตามมาตรฐาน PDPA กรุณาตั้งรหัสผ่านใหม่สำหรับการเข้าใช้งานครั้งแรก',
      confirmButtonText: 'ตั้งรหัสผ่านใหม่ทันที',
      confirmButtonColor: '#3D7A68'
    });
    await openChangePasswordModal(true);
  } else {
    Swal.fire({ icon: 'success', title: `ยินดีต้อนรับ ${user.full_name}`, timer: 1400, showConfirmButton: false });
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
      if (oldPwd !== currentUser.password_hash) {
        Swal.showValidationMessage('รหัสผ่านเดิมไม่ถูกต้อง');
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
      return { newPwd };
    }
  });

  if (!pwdData) return;

  Swal.fire({ title: 'กำลังอัปเดตรหัสผ่าน...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

  const { error } = await db
    .from('users_staff')
    .update({ password_hash: pwdData.newPwd, must_change_pwd: false })
    .eq('staff_id', currentUser.staff_id);

  if (error) {
    Swal.fire({ icon: 'error', title: 'เปลี่ยนรหัสผ่านไม่สำเร็จ', text: error.message });
    return;
  }

  currentUser.password_hash = pwdData.newPwd;
  currentUser.must_change_pwd = false;
  localStorage.setItem('aipass_lpn_user', JSON.stringify(currentUser));
  await writeAuditLog('audit', 'เปลี่ยนรหัสผ่าน', `ผู้ใช้ ${currentUser.username} เปลี่ยนรหัสผ่านด้วยตนเองสำเร็จ`);

  Swal.fire({ icon: 'success', title: 'เปลี่ยนรหัสผ่านสำเร็จ!', text: 'กรุณาใช้รหัสผ่านใหม่ในการเข้าสู่ระบบครั้งถัดไป', confirmButtonColor: '#3D7A68' });
}

function logoutUser() {
  currentUser = null;
  localStorage.removeItem('aipass_lpn_user');
  applyRoleUI();
  populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);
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
    }

    const { data: subs } = await db.from('master_subdistricts').select('*').order('subdistrict_type', { ascending: false }).order('subdistrict_id');
    if (subs) {
      allSubdistricts = subs;
      populateSubdistricts('staff_unit_id', 'staff_subdistrict_id', false);
      populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);
      populateSubdistricts('public_unit_id', 'public_subdistrict_id', false);
    }

    await reloadCoursesMaster();

    const { data: options } = await db.from('master_options').select('*').eq('is_active', true).order('sort_order');
    if (options) {
      const usageHtml = options.filter(o => o.category === 'usage').map(o => `<option value="${o.option_label}">${o.option_label}</option>`).join('');
      const occHtml = options.filter(o => o.category === 'occupation').map(o => `<option value="${o.option_label}">${o.option_label}</option>`).join('');
      document.querySelectorAll('.usage-select').forEach(sel => sel.innerHTML = usageHtml);
      document.querySelectorAll('.occupation-select').forEach(sel => sel.innerHTML = occHtml);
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
    green_active: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#EEFAF5] text-[#1B4E3C] border border-[#BFE8D6]">🟢 ใช้งานจริง</span>',
    blue_pipeline: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F0F7FF] text-[#1E436B] border border-[#C7E0FF]">🔵 รอจัดสรร</span>',
    yellow_quick_win: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FFF9EB] text-[#754D08] border border-[#F8DF9D]">🟡 เร่งรัดได้</span>',
    red_action: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FFF2EE] text-[#7A3525] border border-[#F8C8BB]">🔴 ตกหล่น/ยังไม่เริ่ม</span>',
    gray_ineligible: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F1F5F9] text-[#475569] border border-[#CBD5E1]">⚪ ไม่เข้าเกณฑ์สิทธิ์</span>'
  };
  return map[tier] || map.red_action;
}

function getTierTextThai(tier) {
  const map = {
    green_active: 'สีเขียว (ใช้งานจริงแล้ว — Active)',
    blue_pipeline: 'สีฟ้า (รอระบบจัดสรร — In Pipeline)',
    yellow_quick_win: 'สีเหลือง (เร่งรัดได้ทันที — Quick Win)',
    red_action: 'สีแดง (ตกหล่น/ยังไม่เริ่ม — Action Required)',
    gray_ineligible: 'สีเทา (ไม่เข้าเกณฑ์รับสิทธิ์ — อายุต่ำกว่า 15 ปี / คนต่างด้าว)'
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
    link.download = `สรุปยอด_AiPass_ลำพูน_${activeTermCode.replace('/', '-')}.png`;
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
    link.download = `Infographic_DualTrack_AiPass_ลำพูน_${activeTermCode.replace('/', '-')}.png`;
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
  XLSX.writeFile(wb, `สรุปยอดผลการรายงาน_AiPass_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

function exportDoleGeminiReportExcel() {
  const wb = XLSX.utils.book_new();
  if (dashSummaryCache.doleGeminiGroups.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dashSummaryCache.doleGeminiGroups), 'สรุป4สีแยก3กลุ่ม');
  }
  if (dashSummaryCache.doleGeminiUnits.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dashSummaryCache.doleGeminiUnits), 'ActionList_9หน่วยงาน');
  }
  XLSX.writeFile(wb, `รายงานสถานะ_DOLE_LD_AiPass_Gemini_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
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
    const [viewRes, recRes, stfRes, stuRes, pubRes, reconRes, submRes, areaRes] = await Promise.all([
      db.from('v_export_course_graduates').select('*'),
      db.from('learning_records').select('learner_type, cert_drive_url, record_mode').eq('term_id', activeTermId),
      db.from('users_staff').select('*').eq('role', 'staff').eq('is_active', true),
      db.from('learners_students').select('*').eq('academic_term', activeTermCode),
      db.from('learners_public').select('*'),
      db.from('v_quota_reconciliation').select('*').eq('term_id', activeTermId),
      db.from('unit_report_submissions').select('unit_id, status').eq('term_id', activeTermId).eq('round_id', activeRoundId).eq('scope_level', 'district'),
      db.from('v_area_rankings').select('*').eq('term_id', activeTermId)
    ]);

    const allStf = stfRes.data || [];
    const allStu = stuRes.data || [];
    const allPub = pubRes.data || [];
    dashUnifiedRows = { staff: allStf, student: allStu, public: allPub };

    // 1. คอร์สเรียนจบและชั่วโมงเรียนรู้
    let totalRec = 0, totalHours = 0;
    let sumStaff = 0, sumPri = 0, sumJun = 0, sumSen = 0, sumVoc = 0, sumPub = 0;
    (viewRes.data || []).forEach(r => {
      sumStaff += Number(r['บุคลากร'] || 0);
      sumPri += Number(r['ประถม'] || 0);
      sumJun += Number(r['ม.ต้น'] || 0);
      sumSen += Number(r['ม.ปลาย'] || 0);
      sumVoc += Number(r['ปวช.'] || 0);
      sumPub += Number(r['ประชาชนทั่วไป'] || 0);
      totalRec += Number(r['รวม'] || 0);
      totalHours += Number(r['ชั่วโมงเรียนรู้'] || 0);
    });

    // 2. นับใบรับรองแยกตามกลุ่ม
    let certStf = 0, certPri = 0, certJun = 0, certSen = 0, certVoc = 0, certPub = 0;
    (recRes.data || []).forEach(r => {
      const hasCert = r.cert_drive_url && r.cert_drive_url.trim() !== '';
      if (!hasCert) return;
      if (r.learner_type === 'staff') certStf++;
      else if (r.learner_type === 'student_primary') certPri++;
      else if (r.learner_type === 'student_junior') certJun++;
      else if (r.learner_type === 'student_senior') certSen++;
      else if (r.learner_type === 'student_vocational') certVoc++;
      else if (r.learner_type === 'public') certPub++;
    });
    const certStu = certPri + certJun + certSen + certVoc;
    const totalCerts = certStf + certStu + certPub;

    // 3. นับผู้เข้าอบรม คะแนน และบทเรียนแยก 3 กลุ่ม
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

    // สถิติ Unified Schema + 4 สีสถานะ แยก 3 กลุ่ม
    const dgStf = calcGroupUnifiedStats(allStf, 'staff');
    const dgStu = calcGroupUnifiedStats(allStu, 'student');
    const dgPub = calcGroupUnifiedStats(allPub, 'public');

    // แยกตัวหาร (Denominator) ของ DOLE LD เฉพาะบุคลากร + นักศึกษาเท่านั้น (ไม่รวมประชาชน!)
    const doleDenom = dgStf.total + dgStu.total;
    const doleRegTotal = dgStf.doleReg + dgStu.doleReg;
    const doleConsented4Total = dgStf.doleReady + dgStu.doleReady;
    const doleSkippedTotal = dgStf.doleSkipped + dgStu.doleSkipped;
    const doleQuickWinConsent = (dgStf.dolePartial + dgStu.dolePartial) + (dgStf.doleUnsure + dgStu.doleUnsure);
    const doleRegPct = doleDenom > 0 ? ((doleRegTotal / doleDenom) * 100).toFixed(1) : '0.0';
    const doleC4Pct = doleDenom > 0 ? ((doleConsented4Total / doleDenom) * 100).toFixed(1) : '0.0';

    const gemYesAll = dgStf.gemYes + dgStu.gemYes + dgPub.gemYes;
    const aipassAll = dgStf.aipassAnyReg + dgStu.aipassAnyReg + dgPub.aipassAnyReg;

    // หน่วยที่ส่งรายงาน (จาก 9 หน่วย)
    const submList = submRes.data || [];
    const sentUnits = submList.filter(x => ['submitted', 'verified'].includes(x.status)).length;
    const verifiedUnits = submList.filter(x => x.status === 'verified').length;
    const sentPct = Math.round((sentUnits / 9) * 100);

    // เติม 6 Top KPI Cards
    document.getElementById('kpi6-units-sent').textContent = sentUnits;
    document.getElementById('kpi6-units-sub').textContent = `${sentPct}% ตรวจแล้ว ${verifiedUnits} หน่วย`;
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
    }

    // การ์ด 3: ประชาชนทั่วไป (แสดงคะแนน 1,000+ แทน DOLE LD)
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

    // ตารางเปรียบเทียบ 9 หน่วยงานในหน้าแดชบอร์ด
    const areaRows = areaRes.data || [];
    document.getElementById('dashUnitsCompareBody').innerHTML = areaRows.map(r => `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2 text-[#6E7B75]">${r.unit_code}</td>
        <td class="px-3 py-2 font-medium text-[#2F3633]">${r.unit_name}</td>
        <td class="px-3 py-2 text-center font-semibold text-[#2C5C4E]">${Number(r.staff_registered).toLocaleString()}</td>
        <td class="px-3 py-2 text-center font-semibold text-[#B55941]">${Number(r.student_registered).toLocaleString()}</td>
        <td class="px-3 py-2 text-center text-[#644891]">${Number(r.public_registered).toLocaleString()}</td>
        <td class="px-3 py-2 text-center font-bold">${Number(r.courses_completed).toLocaleString()}</td>
        <td class="px-3 py-2 text-center">${Number(r.certs_attached).toLocaleString()}</td>
        <td class="px-3 py-2 text-right text-[#6E7B75]">${Number(r.staff_score).toLocaleString()}</td>
      </tr>
    `).join('');

    // ตารางสรุป 3 กลุ่ม (Unified Schema)
    const dgRowsMeta = [
      { label: 'บุคลากร', page: 'form-staff', badge: 'bg-[#EEFAF5] text-[#277358]', stats: dgStf, isPublic: false },
      { label: 'นักศึกษา', page: 'form-student', badge: 'bg-[#FFF2EE] text-[#B55039]', stats: dgStu, isPublic: false },
      { label: 'ประชาชนทั่วไป', page: 'form-public', badge: 'bg-[#F5F1FF] text-[#6649AD]', stats: dgPub, isPublic: true }
    ];
    const sumTierG = dgStf.tierGreen + dgStu.tierGreen + dgPub.tierGreen;
    const sumTierB = dgStf.tierBlue + dgStu.tierBlue + dgPub.tierBlue;
    const sumTierY = dgStf.tierYellow + dgStu.tierYellow + dgPub.tierYellow;
    const sumTierR = dgStf.tierRed + dgStu.tierRed + dgPub.tierRed;
    const sumTierGray = dgStf.tierGray + dgStu.tierGray + dgPub.tierGray;
    const sumScore1000 = dgStf.score1000Plus + dgStu.score1000Plus + dgPub.score1000Plus;

    document.getElementById('dashDoleGeminiGroupBody').innerHTML = dgRowsMeta.map(m => `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3.5 py-2.5"><span class="px-2.5 py-1 rounded-full font-semibold ${m.badge}">${m.label}</span></td>
        <td class="px-3.5 py-2.5 text-center font-semibold text-[#2F3633]">${m.stats.total.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center">${m.isPublic ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">ไม่เข้าข่าย (AiPASS ตรง)</span>' : `<span class="text-[#277358] font-semibold">${m.stats.doleReady.toLocaleString()}</span> <span class="text-[10px] text-[#6E7B75]">(${m.stats.total > 0 ? ((m.stats.doleReady / m.stats.total) * 100).toFixed(0) : 0}%)</span>`}</td>
        <td class="px-3.5 py-2.5 text-center text-[#6649AD] font-medium">${m.stats.aipassAnyReg.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#A87010] font-semibold">${m.stats.score1000Plus.toLocaleString()} <span class="text-[10px] font-normal text-[#6E7B75]">(${m.stats.total > 0 ? ((m.stats.score1000Plus / m.stats.total) * 100).toFixed(0) : 0}%)</span></td>
        <td class="px-3.5 py-2.5 text-center font-bold text-[#1B4E3C]">${m.stats.tierGreen.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center font-semibold text-[#3568A3]">${m.stats.tierBlue.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center font-semibold text-[#A87010]">${m.stats.tierYellow.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center font-semibold text-[#B55039]">${m.stats.tierRed.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center font-medium text-[#475569]">${m.stats.tierGray.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center">
          <button onclick="switchPage('${m.page}')" class="px-2.5 py-1 rounded-lg bg-[#FAF8F5] border border-[#EAE4DC] text-[#2C5C4E] font-medium hover:bg-[#EBF4F0]">ดูรายการ →</button>
        </td>
      </tr>
    `).join('') + `
      <tr class="bg-[#FAF8F5] font-bold text-[#2C5C4E] border-t-2 border-[#EAE4DC]">
        <td class="px-3.5 py-2.5">รวมทั้งจังหวัดลำพูน</td>
        <td class="px-3.5 py-2.5 text-center">${(dgStf.total + dgStu.total + dgPub.total).toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#277358]">${doleConsented4Total.toLocaleString()} <span class="text-[10px] font-normal">(${doleC4Pct}% ของ ${doleDenom})</span></td>
        <td class="px-3.5 py-2.5 text-center text-[#6649AD]">${aipassAll.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#A87010]">${sumScore1000.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#1B4E3C]">${sumTierG.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#3568A3]">${sumTierB.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#A87010]">${sumTierY.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#B55039]">${sumTierR.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[#475569]">${sumTierGray.toLocaleString()}</td>
        <td class="px-3.5 py-2.5 text-center text-[11px] font-normal text-[#6E7B75]">ครบ 3 กลุ่ม</td>
      </tr>
    `;

    // ตาราง Action List แจ้งเตือนกลุ่มเร่งรัดรายอำเภอ (9 หน่วยงาน)
    const unitActionRows = allUnits.map(u => {
      const uStf = calcGroupUnifiedStats(allStf.filter(x => x.unit_id === u.unit_id), 'staff');
      const uStu = calcGroupUnifiedStats(allStu.filter(x => x.unit_id === u.unit_id), 'student');
      const uPub = calcGroupUnifiedStats(allPub.filter(x => x.unit_id === u.unit_id), 'public');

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
        unit_id: u.unit_id, unit_code: u.unit_code, unit_name: u.unit_name,
        doleDenom: uDoleDenom, doleC4: uDoleC4, dolePct: uDolePct, doleSkipped: uDoleSkipped,
        green: uGreen, blue: uBlue, yellow: uYellow, red: uRed, gray: uGray,
        priorityScore: uYellow + uRed,
        hintText: hints.join(' · ')
      };
    });

    const sortedAction = [...unitActionRows].sort((a, b) => b.priorityScore - a.priorityScore);
    document.getElementById('dashActionListBody').innerHTML = sortedAction.map(u => `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 font-medium text-[#2F3633]">${u.unit_name}</td>
        <td class="px-3 py-2.5 text-center"><span class="font-semibold text-[#277358]">${u.dolePct}%</span> <span class="text-[10px] text-[#6E7B75]">(${u.doleC4}/${u.doleDenom})</span></td>
        <td class="px-3 py-2.5 text-center font-semibold text-[#1B4E3C]">${u.green}</td>
        <td class="px-3 py-2.5 text-center text-[#3568A3]">${u.blue}</td>
        <td class="px-3 py-2.5 text-center font-bold text-[#A87010]">${u.yellow}</td>
        <td class="px-3 py-2.5 text-center font-bold text-[#B55039]">${u.red}</td>
        <td class="px-3 py-2.5 text-[11px] text-[#4A5550]">${u.hintText}</td>
      </tr>
    `).join('');

    // Cache สำหรับ Export Excel
    dashSummaryCache.groups = [
      { 'กลุ่มเป้าหมาย': 'บุคลากร', 'ผู้เข้าอบรม(คน)': stfPeople, 'คะแนนรวม': stfScore, 'ใบรับรอง': certStf, 'คอร์ส': sumStaff, 'บทเรียน': stfLessons, 'DOLE LD เรียบร้อย': dgStf.doleReady, 'Gemini Active/รอเปิด': dgStf.gemYes },
      { 'กลุ่มเป้าหมาย': 'นักศึกษา (รวม 4 ระดับ)', 'ผู้เข้าอบรม(คน)': stuPeople, 'คะแนนรวม': stuScore, 'ใบรับรอง': certStu, 'คอร์ส': stuCourses, 'บทเรียน': stuLessons, 'DOLE LD เรียบร้อย': dgStu.doleReady, 'Gemini Active/รอเปิด': dgStu.gemYes },
      { 'กลุ่มเป้าหมาย': 'ประชาชนทั่วไป', 'ผู้เข้าอบรม(คน)': pubPeople, 'คะแนนรวม': pubScore, 'ใบรับรอง': certPub, 'คอร์ส': sumPub, 'บทเรียน': pubLessons, 'DOLE LD เรียบร้อย': 'NOT_APPLICABLE', 'Gemini Active/รอเปิด': dgPub.gemYes }
    ];
    dashSummaryCache.doleGeminiGroups = dgRowsMeta.map(m => ({
      'กลุ่มเป้าหมาย': m.label,
      'ผู้รายงานทั้งหมด(คน)': m.stats.total,
      'DOLE LD เรียบร้อย (ครบ 4 ข้อ/สมัครเดิม)': m.isPublic ? 'NOT_APPLICABLE' : m.stats.doleReady,
      'DOLE LD กดข้ามขั้นตอนนี้': m.isPublic ? 'NOT_APPLICABLE' : m.stats.doleSkipped,
      'TH AI Passport (ยืนยันตัวตนแล้ว)': m.stats.aipassVerified,
      'รอเปิดบัญชี TH AI Passport (ผ่าน DOLE LD)': m.isPublic ? 'NOT_APPLICABLE' : m.stats.gemWaitingAccount,
      'คะแนนถึง 1,000+ (พร้อมรับสิทธิ์)': m.stats.score1000Plus,
      'ครบ 1,000 รอกดรับสิทธิ์': m.stats.readyToClaim1000,
      'สีเขียว (Active)': m.stats.tierGreen,
      'สีฟ้า (In Pipeline)': m.stats.tierBlue,
      'สีเหลือง (Quick Win)': m.stats.tierYellow,
      'สีแดง (Action Required)': m.stats.tierRed,
      'ไม่เข้าเกณฑ์ (<15 ปี/ต่างด้าว)': m.stats.tierGray,
      'DOLE LD รหัส G-Code (ต่างด้าว)': m.isPublic ? 'NOT_APPLICABLE' : m.stats.doleGcode
    }));
    dashSummaryCache.doleGeminiUnits = sortedAction.map(u => ({
      'รหัส': u.unit_code, 'หน่วยงาน': u.unit_name,
      'กลุ่มเป้าหมาย DOLE LD (บุคลากร+นศ.)': u.doleDenom,
      'DOLE LD เรียบร้อย (ครบ 4 ข้อ/สมัครเดิม)': u.doleC4,
      'ร้อยละ DOLE LD เรียบร้อย (%)': u.dolePct,
      'กลุ่มกดข้ามขั้นตอนนี้': u.doleSkipped,
      'สีเขียว Active': u.green, 'สีฟ้า In Pipeline': u.blue, 'สีเหลือง Quick Win': u.yellow, 'สีแดง Action': u.red, 'ไม่เข้าเกณฑ์ (<15/ต่างด้าว)': u.gray,
      'ประเด็นเร่งรัด': u.hintText
    }));
    dashSummaryCache.units = areaRows.map(r => {
      const ua = unitActionRows.find(x => x.unit_id === r.unit_id) || {};
      return {
        'รหัส': r.unit_code, 'หน่วยงาน': r.unit_name, 'บุคลากร(คน)': r.staff_registered,
        'นักศึกษา(คน)': r.student_registered, 'ประชาชน(คน)': r.public_registered,
        'คอร์สจบ': r.courses_completed, 'ใบรับรอง': r.certs_attached, 'คะแนนรวมบุคลากร': r.staff_score,
        'DOLE LD เรียบร้อย (%)': ua.dolePct || '0.0', 'Active (สีเขียว)': ua.green || 0
      };
    });

    // 4. เป้าหมายนักศึกษา (Top-Down)
    document.getElementById('grp-staff').textContent = sumStaff.toLocaleString();
    document.getElementById('grp-primary').textContent = sumPri.toLocaleString();
    document.getElementById('grp-junior').textContent = sumJun.toLocaleString();
    document.getElementById('grp-senior').textContent = sumSen.toLocaleString();
    document.getElementById('grp-vocational').textContent = sumVoc.toLocaleString();
    document.getElementById('grp-public').textContent = sumPub.toLocaleString();

    let qGrand = 0, qPrison = 0, qNet = 0, qPri = 0, qJun = 0, qSen = 0, qVoc = 0;
    (reconRes.data || []).forEach(r => {
      qGrand += Number(r.target_total || 0);
      qPrison += Number(r.prison_total || 0);
      qPri += Number(r.target_primary || 0);
      qJun += Number(r.target_junior || 0);
      qSen += Number(r.target_senior || 0);
      qVoc += Number(r.target_vocational || 0);
    });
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

// ======================== PAGE 1B: DUAL-TRACK INFOGRAPHIC (1 PAGE) ========================
async function loadInfographicPage() {
  try {
    const [stfRes, stuRes, pubRes, viewRes] = await Promise.all([
      db.from('users_staff').select('*').eq('role', 'staff').eq('is_active', true),
      db.from('learners_students').select('*').eq('academic_term', activeTermCode),
      db.from('learners_public').select('*'),
      db.from('v_export_course_graduates').select('*')
    ]);

    const allStf = stfRes.data || [];
    const allStu = stuRes.data || [];
    const allPub = pubRes.data || [];
    const stfStu = [...allStf.map(r => ({ ...r, _g: 'staff' })), ...allStu.map(r => ({ ...r, _g: 'student' }))];
    const allCombined = [...stfStu, ...allPub.map(r => ({ ...r, _g: 'public' }))];

    const sStf = calcGroupUnifiedStats(allStf, 'staff');
    const sStu = calcGroupUnifiedStats(allStu, 'student');
    const sPub = calcGroupUnifiedStats(allPub, 'public');

    const totalAll = allCombined.length;
    const totalCourses = (viewRes.data || []).reduce((s, r) => s + Number(r['รวม'] || 0), 0);
    const totalScore = allCombined.reduce((s, r) => s + Number(r.aipass_score || 0), 0);
    const totalLessons = allCombined.reduce((s, r) => s + Number(r.aipass_lessons || 0), 0);

    const tG = sStf.tierGreen + sStu.tierGreen + sPub.tierGreen;
    const tB = sStf.tierBlue + sStu.tierBlue + sPub.tierBlue;
    const tY = sStf.tierYellow + sStu.tierYellow + sPub.tierYellow;
    const tR = sStf.tierRed + sStu.tierRed + sPub.tierRed;
    const tGr = sStf.tierGray + sStu.tierGray + sPub.tierGray;
    const eligibleAll = Math.max(0, totalAll - tGr);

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

    // Zone 2: Staff + Student (DOLE LD Track — Denominator EXCLUDES Public!)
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

    // Zone 3: Public Track (Direct AiPASS)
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

    const distUnits = allUnits.filter(u => u.unit_type === 'district');
    document.getElementById('info-z3-district-list').innerHTML = distUnits.map(u => {
      const cnt = allPub.filter(x => x.unit_id === u.unit_id).length;
      return `<div class="flex items-center justify-between px-3 py-1.5 rounded-xl bg-white border border-[#EAE4DC]"><span class="truncate text-[#4A5550]">${u.unit_name.replace('สกร.ระดับอำเภอ', 'อ.')}</span><strong class="text-[#6649AD] shrink-0">${cnt} คน</strong></div>`;
    }).join('');

    // Zone 4 Left: Ranking Districts by Complete 3-System Active Rate (DOLE LD + AiPASS + Gemini)
    const medals = ['🥇', '🥈', '🥉'];
    const rankRows = allUnits.map(u => {
      const uStf = allStf.filter(x => x.unit_id === u.unit_id);
      const uStu = allStu.filter(x => x.unit_id === u.unit_id);
      const uPub = allPub.filter(x => x.unit_id === u.unit_id);
      const st1 = calcGroupUnifiedStats(uStf, 'staff');
      const st2 = calcGroupUnifiedStats(uStu, 'student');
      const st3 = calcGroupUnifiedStats(uPub, 'public');
      const tot = st1.total + st2.total + st3.total;
      const green = st1.tierGreen + st2.tierGreen + st3.tierGreen;
      const pct = tot > 0 ? (green / tot) * 100 : 0;
      return { name: u.unit_name, total: tot, green, pct };
    }).sort((a, b) => b.pct - a.pct || b.green - a.green);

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

    // Zone 4 Right: Bottleneck Analysis (Top issue_flags across all groups)
    const flagCounts = {};
    allCombined.forEach(r => {
      const flags = parseJsonArrayField(r.issue_flags);
      flags.forEach(f => {
        if (f === 'email_valid') return; // Positive check, not a bottleneck
        flagCounts[f] = (flagCounts[f] || 0) + 1;
      });
    });
    // Also include skipped count as bottleneck if not explicitly checked
    const sortedFlags = Object.entries(flagCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const bnBox = document.getElementById('info-z4-bottlenecks');
    if (!sortedFlags.length) {
      bnBox.innerHTML = `
        <div class="p-4 rounded-2xl bg-[#EEFAF5]/70 border border-[#C6ECDC] text-center text-[#277358]">
          <p class="font-semibold">ยังไม่พบรายการอุปสรรคที่บันทึกเข้ามาในรอบนี้</p>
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

async function loadGroupReportList(groupType) {
  try {
    let data = [];
    if (groupType === 'staff') {
      const res = await db.from('users_staff').select('*').eq('role', 'staff').eq('is_active', true).order('staff_id', { ascending: false });
      data = res.data || [];
    } else if (groupType === 'student') {
      const res = await db.from('learners_students').select('*').eq('academic_term', activeTermCode).order('student_id', { ascending: false });
      data = res.data || [];
    } else if (groupType === 'public') {
      const res = await db.from('learners_public').select('*').order('public_id', { ascending: false });
      data = res.data || [];
    }
    groupReportCache[groupType] = data;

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
  const tierVal = document.getElementById(`rep-${groupType}-tier`)?.value || '';
  const gemVal = document.getElementById(`rep-${groupType}-gem`)?.value || '';
  const levelVal = groupType === 'student' ? (document.getElementById('rep-student-level')?.value || '') : '';

  return rows.filter(r => {
    if (unitVal && String(r.unit_id) !== String(unitVal)) return false;
    if (tierVal && classifyRecordStatus4Color(r, groupType) !== tierVal) return false;
    if (gemVal && getEffectiveGeminiStatus(r, groupType) !== gemVal) return false;
    if (levelVal && r.education_level !== levelVal) return false;
    if (kw) {
      const hay = `${r.full_name || ''} ${r.position || ''} ${r.staff_category || ''} ${r.occupation_type || ''} ${r.occupation_other || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

function renderGroupReportTable(groupType) {
  const tbody = document.getElementById(`rep-${groupType}-tbody`);
  if (!tbody) return;
  const filtered = getFilteredGroupRows(groupType);

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center py-6 text-[#6E7B75]">ยังไม่มีข้อมูลที่ตรงกับเงื่อนไขการค้นหา</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.slice(0, 150).map((r, i) => {
    const unit = allUnits.find(u => u.unit_id === r.unit_id);
    const sub = allSubdistricts.find(s => s.subdistrict_id === r.subdistrict_id);
    const unitLabel = (unit ? unit.unit_name : '-') + (sub ? `<br><span class="text-[10px] text-[#6E7B75]">${sub.subdistrict_name}</span>` : '');
    const tier = classifyRecordStatus4Color(r, groupType);
    const flags = parseJsonArrayField(r.issue_flags).filter(f => f !== 'email_valid');
    const flagNote = flags.length ? `<p class="text-[10px] text-[#B55039] mt-0.5">อุปสรรค: ${flags.map(f => ISSUE_FLAG_LABELS[f] || f).join(', ')}</p>` : '';

    let primaryCol = '';
    if (groupType === 'staff') {
      primaryCol = `<p class="font-medium text-[#2F3633]">${r.full_name || '-'}</p><p class="text-[10px] text-[#6E7B75]">${r.position || '-'} · ${r.staff_category || '-'}</p>${flagNote}`;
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
          <br><span class="text-[10px] text-[#6E7B75]">${Number(r.aipass_lessons || 0).toLocaleString()} บทเรียน</span>
        </td>
      </tr>
    `;
  }).join('');
}

function exportGroupReportExcel(groupType) {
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
  P51: 19,
  '5101': 29,
  '5102': 22,
  '5103': 9,
  '5104': 14,
  '5105': 12,
  '5106': 13,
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
    targetNote: 'หมายเหตุ: เป้าหมายบุคลากรตั้งต้น 132 คน ครอบคลุมสำนักงาน สกร.ประจำจังหวัดลำพูน และ สกร.ระดับอำเภอทั้ง 8 แห่ง (แอดมินจังหวัดปรับแก้ได้)',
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
  try {
    const saved = localStorage.getItem('aipass_lpn_staff_targets');
    if (saved) return { ...DEFAULT_STAFF_TARGETS, ...JSON.parse(saved) };
  } catch (e) {}
  return { ...DEFAULT_STAFF_TARGETS };
}

function getPublicTargetsMap() {
  try {
    const saved = localStorage.getItem('aipass_lpn_public_targets');
    if (saved) return JSON.parse(saved);
  } catch (e) {}
  return {};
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
    const certs = uRecs.filter(r => r.cert_drive_url && r.cert_drive_url.trim() !== '').length;
    const courses = uRecs.filter(r => r.record_mode === 'course_completed').length;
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
    (u, code, isProv, uPeople) => staffTargetMap[code] ?? uPeople.length ?? 0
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
    db.from('users_staff').select('*').eq('role', 'staff').eq('is_active', true),
    db.from('learners_students').select('*').eq('academic_term', activeTermCode),
    db.from('learners_public').select('*'),
    db.from('learning_records').select('unit_id, learner_type, cert_drive_url, record_mode').eq('term_id', activeTermId),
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
      db.from('users_staff').select('full_name, position, unit_id, aipass_score, aipass_lessons').eq('role', 'staff').order('aipass_score', { ascending: false }).limit(10),
      db.from('v_quota_reconciliation').select('*').eq('term_id', activeTermId),
      db.from('users_staff').select('*').eq('role', 'staff').eq('is_active', true),
      db.from('learners_students').select('*').eq('academic_term', activeTermCode),
      db.from('learners_public').select('*'),
      db.from('learning_records').select('unit_id, learner_type, cert_drive_url, record_mode').eq('term_id', activeTermId)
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
    renderTop10Courses();
    renderTop10Scores();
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
  box.innerHTML = top10ScoreRows.map((s, idx) => {
    const u = allUnits.find(x => x.unit_id === s.unit_id);
    return `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EAE4DC]">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-6 text-center font-bold">${medals[idx] || (idx + 1)}</span>
          <div class="min-w-0">
            <p class="font-semibold text-[#2F3633] truncate">${s.full_name}</p>
            <p class="text-[11px] text-[#6E7B75] truncate">${s.position || '-'} • ${u ? u.unit_name : ''}</p>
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
  XLSX.utils.book_append_sheet(wb, wsArea, 'จัดอันดับ9หน่วยงาน');
  XLSX.utils.book_append_sheet(wb, wsTop10, 'Top10หลักสูตรยอดนิยม');
  XLSX.writeFile(wb, `รายงานสรุปผล_9หน่วยงาน_AiPass_ลำพูน_${activeTermCode.replace('/', '-')}.xlsx`);
}

// ======================== PAGE 3: 2-TIER VERIFICATION WORKFLOW ========================
function loadVerificationPage() {
  const distSel = document.getElementById('verifyDistrictSelect');
  if (currentUser && (currentUser.role === 'district_admin' || currentUser.role === 'subdistrict_admin')) {
    distSel.value = currentUser.unit_id;
    distSel.disabled = true;
  } else {
    distSel.disabled = false;
  }
  loadDistrictVerificationView();
  loadProvinceVerificationView();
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

  const subs = allSubdistricts.filter(s => s.unit_id === unitId);
  const [submRes, recRes, stfRes] = await Promise.all([
    db.from('unit_report_submissions').select('*').eq('term_id', activeTermId).eq('round_id', activeRoundId).eq('unit_id', unitId),
    db.from('learning_records').select('subdistrict_id, learner_type, learner_ref_id, cert_drive_url, record_mode').eq('term_id', activeTermId).eq('unit_id', unitId),
    db.from('users_staff').select('subdistrict_id, aipass_score, aipass_lessons').eq('unit_id', unitId).eq('role', 'staff')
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
        <input id="sub-cert-name" class="w-full px-3 py-2 border rounded-xl" value="${currentUser ? currentUser.full_name : ''}" placeholder="ชื่อผู้รับรองข้อมูล">
        <input id="sub-cert-pos" class="w-full px-3 py-2 border rounded-xl" value="${currentUser ? (currentUser.position || '') : ''}" placeholder="ตำแหน่งผู้รับรอง">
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
          <input id="dist-cert-name" class="w-full px-3 py-2 border rounded-xl" value="${currentUser ? currentUser.full_name : ''}">
        </div>
        <div>
          <label class="block text-gray-600 mb-1">ตำแหน่ง *</label>
          <input id="dist-cert-pos" class="w-full px-3 py-2 border rounded-xl" value="${currentUser ? (currentUser.position || '') : ''}">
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
async function loadPortfolioStaffList() {
  let query = db.from('users_staff').select('*').eq('is_active', true).order('full_name');
  if (currentUser && currentUser.role === 'staff') {
    query = query.eq('staff_id', currentUser.staff_id);
  } else if (currentUser && currentUser.role === 'district_admin') {
    query = query.eq('unit_id', currentUser.unit_id);
  }
  const { data } = await query;
  portfolioStaffList = (data || []).filter(u => u.role === 'staff' || (currentUser && u.staff_id === currentUser.staff_id));

  const sel = document.getElementById('portfolioStaffSelect');
  if (!portfolioStaffList.length) {
    sel.innerHTML = '<option value="">— ยังไม่มีข้อมูลบุคลากรที่ส่งรายงาน —</option>';
    return;
  }
  sel.innerHTML = portfolioStaffList.map(s => `<option value="${s.staff_id}">${s.full_name} (${s.position || 'บุคลากร'})</option>`).join('');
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
async function loadUsersManagement() {
  if (!currentUser || !['super_admin', 'district_admin'].includes(currentUser.role)) return;
  let query = db.from('users_staff').select('*').order('role').order('username');
  if (currentUser.role === 'district_admin') query = query.eq('unit_id', currentUser.unit_id);
  const { data } = await query;
  manageUsersList = data || [];
  renderUsersTable();
}

function renderUsersTable() {
  const kw = (document.getElementById('userSearchInput').value || '').toLowerCase().trim();
  const rf = document.getElementById('userRoleFilter').value;
  const roleLabel = { super_admin: 'แอดมินจังหวัด', district_admin: 'แอดมินอำเภอ', subdistrict_admin: 'ผู้ดูแล ศกร.ระดับตำบล', staff: 'บุคลากร' };

  const filtered = manageUsersList.filter(u => {
    const mKw = (u.username || '').toLowerCase().includes(kw) || (u.full_name || '').toLowerCase().includes(kw);
    const mRole = !rf || u.role === rf;
    return mKw && mRole;
  });

  const tbody = document.getElementById('usersTableBody');
  tbody.innerHTML = filtered.map(u => {
    const unit = allUnits.find(x => x.unit_id === u.unit_id);
    const sub = allSubdistricts.find(x => x.subdistrict_id === u.subdistrict_id);
    return `
      <tr class="hover:bg-[#FAF8F5]">
        <td class="px-3 py-2.5 font-mono text-xs font-semibold text-[#2C5C4E]">${u.username}</td>
        <td class="px-3 py-2.5">
          <p class="font-medium text-[#2F3633]">${u.full_name}</p>
          <p class="text-[11px] text-[#6E7B75]">${u.position || '-'}</p>
        </td>
        <td class="px-3 py-2.5 text-center text-xs"><span class="px-2 py-0.5 rounded-full bg-[#FAF8F5] border border-[#EAE4DC]">${roleLabel[u.role] || u.role}</span></td>
        <td class="px-3 py-2.5 text-xs text-[#6E7B75]">${unit ? unit.unit_name : '-'}${sub ? ` (${sub.subdistrict_name})` : ''}</td>
        <td class="px-3 py-2.5 text-center text-xs">${u.is_active ? '<span class="text-[#3D7A68] font-medium">● ใช้งาน</span>' : '<span class="text-gray-400">● ปิด</span>'}</td>
        <td class="px-3 py-2.5 text-center">
          <div class="flex items-center justify-center gap-1.5">
            <button onclick="resetUserPassword(${u.staff_id}, '${u.username}')" class="px-2.5 py-1 rounded-lg bg-[#FEF7E6] text-[#9E6B1E] border border-[#F3E2BA] text-[11px] font-medium hover:bg-[#F9ECCB]">รีเซ็ตรหัส</button>
            <button onclick="toggleUserActive(${u.staff_id}, ${!u.is_active})" class="px-2.5 py-1 rounded-lg bg-white border border-[#EAE4DC] text-[11px] text-[#6E7B75] hover:bg-[#FAF8F5]">${u.is_active ? 'ปิดใช้' : 'เปิดใช้'}</button>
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

  const { error } = await db.from('users_staff').update({ password_hash: newPwd.trim(), must_change_pwd: true }).eq('staff_id', staffId);
  if (error) { Swal.fire({ icon: 'error', title: 'ไม่สำเร็จ', text: error.message }); return; }
  await writeAuditLog('pwd_reset', 'แอดมินรีเซ็ตรหัสผ่าน', `รีเซ็ตรหัสผ่านให้บัญชี ${username}`);
  Swal.fire({ icon: 'success', title: 'รีเซ็ตรหัสผ่านเรียบร้อย', text: `รหัสชั่วคราวของ ${username} คือ: ${newPwd.trim()}`, confirmButtonColor: '#3D7A68' });
}

async function toggleUserActive(staffId, nextActive) {
  await db.from('users_staff').update({ is_active: nextActive }).eq('staff_id', staffId);
  await loadUsersManagement();
}

async function openAddUserModal() {
  const unitOpts = allUnits
    .filter(u => currentUser.role === 'super_admin' || u.unit_id === currentUser.unit_id)
    .map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');

  const { value: val } = await Swal.fire({
    title: 'เพิ่มบัญชีผู้ใช้งานใหม่',
    html: `
      <div class="text-left text-xs space-y-2.5">
        <div class="grid grid-cols-2 gap-2">
          <div><label class="block text-gray-600 mb-1">Username *</label><input id="au-user" class="w-full px-3 py-2 border rounded-xl" placeholder="เช่น staff001"></div>
          <div><label class="block text-gray-600 mb-1">รหัสผ่านเริ่มต้น *</label><input id="au-pwd" class="w-full px-3 py-2 border rounded-xl" value="lpn2569"></div>
        </div>
        <div><label class="block text-gray-600 mb-1">ชื่อ-สกุล *</label><input id="au-name" class="w-full px-3 py-2 border rounded-xl" placeholder="เช่น นายสมชาย ใจดี"></div>
        <div class="grid grid-cols-2 gap-2">
          <div><label class="block text-gray-600 mb-1">ตำแหน่ง</label><input id="au-pos" class="w-full px-3 py-2 border rounded-xl" placeholder="ครู ศกร.ระดับตำบล"></div>
          <div><label class="block text-gray-600 mb-1">บทบาท</label>
            <select id="au-role" class="w-full px-3 py-2 border rounded-xl">
              <option value="staff">บุคลากร</option>
              <option value="subdistrict_admin">ผู้ดูแล ศกร.ระดับตำบล</option>
              ${currentUser.role === 'super_admin' ? '<option value="district_admin">แอดมินอำเภอ</option>' : ''}
            </select>
          </div>
        </div>
        <div><label class="block text-gray-600 mb-1">สังกัดหน่วยงาน</label><select id="au-unit" class="w-full px-3 py-2 border rounded-xl">${unitOpts}</select></div>
      </div>
    `,
    confirmButtonText: 'สร้างบัญชี',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const username = document.getElementById('au-user').value.trim();
      const pwd = document.getElementById('au-pwd').value.trim();
      const name = document.getElementById('au-name').value.trim();
      if (!username || !pwd || !name) { Swal.showValidationMessage('กรุณากรอกข้อมูลให้ครบ'); return false; }
      return {
        username,
        password_hash: pwd,
        full_name: name,
        position: document.getElementById('au-pos').value.trim() || 'บุคลากร',
        role: document.getElementById('au-role').value,
        unit_id: parseInt(document.getElementById('au-unit').value),
        is_active: true,
        must_change_pwd: true
      };
    }
  });
  if (!val) return;
  const { error } = await db.from('users_staff').insert([val]);
  if (error) { Swal.fire({ icon: 'error', title: 'สร้างบัญชีไม่สำเร็จ', text: error.message }); return; }
  await writeAuditLog('audit', 'สร้างบัญชีผู้ใช้ใหม่', `สร้างบัญชี ${val.username}`);
  await loadUsersManagement();
  Swal.fire({ icon: 'success', title: 'สร้างบัญชีสำเร็จ!', confirmButtonColor: '#3D7A68' });
}

// ======================== GRADUATES TABLE & EXCEL EXPORT ========================
async function loadGraduatesTable() {
  const { data } = await db.from('v_export_course_graduates').select('*');
  graduatesData = data || [];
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
  if (currentUser && currentUser.role === 'district_admin') {
    distSel.value = currentUser.unit_id;
    distSel.disabled = true;
  } else {
    distSel.disabled = false;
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

// ======================== COURSE CATALOG MANAGEMENT ========================
function renderCourseCatalogTable() {
  const kw = (document.getElementById('catalogSearchInput').value || '').toLowerCase().trim();
  const typeFilter = document.getElementById('catalogTypeFilter').value;
  const isSuper = currentUser && currentUser.role === 'super_admin';

  const filtered = allCourses.filter(c => {
    const matchKw = (c.course_name || '').toLowerCase().includes(kw) || (c.description || '').toLowerCase().includes(kw);
    const matchType = !typeFilter || c.course_type === typeFilter;
    return matchKw && matchType;
  });

  const tbody = document.getElementById('courseCatalogBody');
  tbody.innerHTML = filtered.map(c => `
    <tr class="hover:bg-[#FAF8F5]">
      <td class="px-3 py-2.5 text-center text-xs text-[#6E7B75]">${c.export_course_code || c.course_order}</td>
      <td class="px-3 py-2.5">
        <p class="font-medium text-[#2F3633]">${c.course_name}</p>
        ${c.description ? `<p class="text-[11px] text-[#6E7B75] mt-0.5">${c.description}</p>` : ''}
      </td>
      <td class="px-3 py-2.5 text-center text-xs"><span class="px-2 py-0.5 rounded-lg bg-[#FAF8F5] border border-[#EAE4DC]">${c.course_type || '-'}</span></td>
      <td class="px-3 py-2.5 text-center text-xs">${c.has_certificate ? '<span class="text-[#3D7A68] font-medium">มีใบรับรอง</span>' : '<span class="text-gray-400">ไม่มี</span>'}</td>
      <td class="px-3 py-2.5 text-center text-xs">${c.lesson_count || 0}</td>
      <td class="px-3 py-2.5 text-center text-xs">${c.learning_hours || 0}</td>
      <td class="px-3 py-2.5 text-center text-xs">${c.is_reportable ? '<span class="text-[#3D7A68]">● เปิด</span>' : '<span class="text-gray-400">● ปิด</span>'}</td>
      <td class="px-3 py-2.5 text-center">
        ${isSuper ? `<button onclick="openCourseModal(${c.course_id})" class="px-2.5 py-1 rounded-lg bg-[#EBF4F0] text-[#2C5C4E] text-xs font-medium hover:bg-[#D4E6DF]">แก้ไข</button>` : '<span class="text-xs text-gray-400">-</span>'}
      </td>
    </tr>
  `).join('');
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
        source_origin: existing ? existing.source_origin : 'เพิ่มเติมโดยจังหวัดลำพูน'
      };
    }
  });
  if (!val) return;

  let err;
  if (existing) ({ error: err } = await db.from('master_courses').update(val).eq('course_id', existing.course_id));
  else { val.course_order = nextOrder; ({ error: err } = await db.from('master_courses').insert([val])); }

  if (err) { Swal.fire({ icon: 'error', title: 'บันทึกหลักสูตรไม่สำเร็จ', text: err.message }); return; }
  await reloadCoursesMaster();
  renderCourseCatalogTable();
  Swal.fire({ icon: 'success', title: 'บันทึกข้อมูลหลักสูตรเรียบร้อยแล้ว', confirmButtonColor: '#3D7A68' });
}

// ======================== SMART MULTI-SELECT & ONBOARDING FORMS ========================
const selectedCoursesMap = { staff: new Set(), student: new Set(), public: new Set() };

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
    if (scoreEl) { scoreEl.value = 0; scoreEl.disabled = true; }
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

    if (scoreEl) scoreEl.disabled = false;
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

function evaluatePublicTrackForm() {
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

    if (scoreEl) { scoreEl.value = 0; scoreEl.disabled = true; }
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

    if (scoreEl) scoreEl.disabled = false;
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
    const certTag = c.has_certificate ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-[#EBF4F0] text-[#2C5C4E]">ใบรับรอง</span>' : '';
    return `
      <label class="course-chip-item flex items-start gap-2 p-2 rounded-xl border border-[#EAE4DC] bg-white cursor-pointer hover:border-[#3D7A68] transition">
        <input type="checkbox" ${checked} onchange="onToggleCourseItem('${prefix}', ${c.course_id}, this.checked)" class="mt-0.5 rounded accent-[#3D7A68]">
        <div class="min-w-0 flex-1">
          <p class="text-[#2F3633] leading-snug">[${c.export_course_code || c.course_order}] ${c.course_name}</p>
          <div class="flex items-center gap-1.5 mt-0.5 text-[10px] text-[#6E7B75]"><span>${c.learning_hours} ชม.</span> ${certTag}</div>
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
    const unitId = parseInt(fd.get('unit_id'));
    const subdistrictId = fd.get('subdistrict_id') ? parseInt(fd.get('subdistrict_id')) : null;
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

    // ฟังก์ชันช่วย Strip คอลัมน์ใหม่หากฐานข้อมูลยังไม่ได้รันสคริปต์ phase4_5
    const stripNewCols = (obj) => {
      const copy = { ...obj };
      delete copy.dole_consent_status;
      delete copy.dole_missing_consents;
      delete copy.issue_flags;
      delete copy.citizen_channel;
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
        aipass_lessons: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_lessons')) || 0),
        dole_ld_status: doleStatus,
        dole_consent_status: consentStatus,
        dole_missing_consents: consentStatus === 'consented_partial' ? missingConsents : [],
        issue_flags: issueFlags,
        gemini_ent_status: gemStatus,
        gemini_ent_source: ['registered_new', 'registered_previously'].includes(doleStatus) ? 'dole_ld' : 'aipass_1000',
        gemini_ent_updated_at: new Date().toISOString()
      };

      if (currentUser && currentUser.role === 'staff') {
        let { error: updErr } = await db.from('users_staff').update(staffPayload).eq('staff_id', currentUser.staff_id);
        if (updErr && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status)/i.test(updErr.message)) {
          ({ error: updErr } = await db.from('users_staff').update(stripNewCols(staffPayload)).eq('staff_id', currentUser.staff_id));
        }
        if (updErr) throw updErr;
        learnerRefId = currentUser.staff_id;
      } else {
        const insertObj = { username: 'staff_' + Date.now(), password_hash: 'lpn2569', role: 'staff', ...staffPayload };
        let { data: staffData, error: staffErr } = await db.from('users_staff').insert([insertObj]).select('staff_id').single();
        if (staffErr && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status)/i.test(staffErr.message)) {
          ({ data: staffData, error: staffErr } = await db.from('users_staff').insert([stripNewCols(insertObj)]).select('staff_id').single());
        }
        if (staffErr) throw staffErr;
        learnerRefId = staffData.staff_id;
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
        aipass_lessons: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_lessons')) || 0),
        dole_ld_status: doleStatus,
        dole_consent_status: consentStatus,
        dole_missing_consents: consentStatus === 'consented_partial' ? missingConsents : [],
        issue_flags: issueFlags,
        gemini_ent_status: gemStatus,
        gemini_ent_source: ['under_15', 'foreign_ineligible'].includes(aipassStatus) ? 'not_eligible' : (['registered_new', 'registered_previously'].includes(doleStatus) ? 'dole_ld' : 'aipass_1000')
      };
      let { data: stuData, error: stuErr } = await db.from('learners_students').insert([stuPayload]).select('student_id').single();
      if (stuErr && /(dole_consent_status|dole_missing_consents|issue_flags|aipass_status)/i.test(stuErr.message)) {
        ({ data: stuData, error: stuErr } = await db.from('learners_students').insert([stripNewCols(stuPayload)]).select('student_id').single());
      }
      if (stuErr) throw stuErr;
      learnerRefId = stuData.student_id;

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
        occupation_other: fd.get('occupation_other') || null,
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
        aipass_lessons: isNoAipassAccount ? 0 : (parseInt(fd.get('aipass_lessons')) || 0),
        gemini_ent_status: gemStatus,
        gemini_ent_source: 'aipass_1000'
      };
      let { data: pubData, error: pubErr } = await db.from('learners_public').insert([pubPayload]).select('public_id').single();
      if (pubErr && /(dole_consent_status|dole_missing_consents|issue_flags|citizen_channel|aipass_status|dole_ld_status)/i.test(pubErr.message)) {
        const safePub = stripNewCols(pubPayload);
        delete safePub.dole_ld_status;
        delete safePub.aipass_status;
        ({ data: pubData, error: pubErr } = await db.from('learners_public').insert([safePub]).select('public_id').single());
      }
      if (pubErr) throw pubErr;
      learnerRefId = pubData.public_id;
    }

    const usageChoiceVal = isNoAipassAccount ? null : (fd.get('usage_choice') || null);
    const usageCustomVal = isNoAipassAccount ? null : (fd.get('usage_custom') || null);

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
      : selectedIds.map(cid => ({
          round_id: activeRoundId,
          term_id: activeTermId,
          learner_type: learnerTypeEnum,
          learner_ref_id: learnerRefId,
          unit_id: unitId,
          subdistrict_id: subdistrictId,
          course_id: cid,
          record_mode: 'course_completed',
          cert_drive_url: certUrl,
          usage_choice: usageChoiceVal,
          usage_custom: usageCustomVal,
          future_interest: fd.get('future_interest') || null
        }));

    let { error: recErr } = await db.from('learning_records').insert(recordsToInsert);
    if (recErr && /usage_choice/i.test(recErr.message)) {
      const fallbackRecs = recordsToInsert.map(r => ({ ...r, usage_choice: r.usage_choice || '-' }));
      ({ error: recErr } = await db.from('learning_records').insert(fallbackRecs));
    }
    if (recErr) throw recErr;

    Swal.fire({
      icon: 'success',
      title: 'บันทึกข้อมูลเรียบร้อยแล้ว!',
      text: isRegOnly
        ? 'บันทึกสถานะการสมัครและรับสิทธิ์เรียบร้อยแล้ว'
        : `บันทึกสถานะและผลการจบหลักสูตรจำนวน ${selectedIds.length} หลักสูตรเรียบร้อยแล้ว`,
      confirmButtonColor: '#3D7A68'
    });

    form.reset();
    if (groupType === 'student') {
      const sDole = document.getElementById('student_dole_ld_status');
      if (sDole) { sDole.dataset.autoSwitchedForeign = ''; sDole.dataset.prevNonForeignVal = ''; }
    }
    selectedCoursesMap[groupType].clear();
    document.getElementById(`${groupType}-selected-count`).textContent = '0';
    document.getElementById(`${groupType}-course-picker-wrap`).classList.remove('hidden');
    document.getElementById(`${groupType}-cert-upload-box`).classList.add('hidden');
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
