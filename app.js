// =====================================================================
// AiPass Lamphun — Phase 3 Application Logic
// รองรับ: Login/RBAC, ภาคเรียนยืดหยุ่น, จัดสรรยอด Top-Down พร้อมเตือนไม่ลงตัว,
//        เพิ่ม/แก้ไขหลักสูตร, Multi-Select, DOLE LD & Gemini Enterprise, Drive Upload
// =====================================================================

const db = window.supabase.createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_KEY);

// State หลักของระบบ
let currentUser = null;        // บัญชีที่ล็อกอินอยู่ (หรือ null หากเป็นโหมดสาธารณะ)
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

document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  setupMobileSidebar();
  restoreSession();
  await loadMasterData();
  await loadDashboardData();
});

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
  if (pageId === 'graduates') loadGraduatesTable();
  if (pageId === 'quotas') loadQuotaManagement();
  if (pageId === 'courses') renderCourseCatalogTable();
  lucide.createIcons();
}

// ======================== LOGIN & ROLE-BASED ACCESS ========================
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
      subdistrict_admin: 'ผู้ดูแล ศกร.ตำบล',
      staff: 'บุคลากร'
    };
    document.getElementById('authRoleBadge').textContent = roleLabelMap[currentUser.role] || currentUser.role;
    document.getElementById('authAvatar').textContent = (currentUser.full_name || 'U').charAt(0);

    // เติมข้อมูลอัตโนมัติในฟอร์มบุคลากร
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

  // ปุ่มเฉพาะสิทธิ์
  document.getElementById('btnAddTerm').classList.toggle('hidden', !isSuper);
  document.getElementById('btnSaveProvinceQuotas').classList.toggle('hidden', !isSuper);
  document.getElementById('btnAddCourse').classList.toggle('hidden', !isSuper);
  document.getElementById('btnSaveSubdistrictQuotas').classList.toggle('hidden', !(isSuper || isDistrict));
  document.getElementById('quotaAuthNotice').classList.toggle('hidden', isSuper || isDistrict);
}

async function openLoginModal() {
  const { value: creds } = await Swal.fire({
    title: 'เข้าสู่ระบบ AiPass ลำพูน',
    html: `
      <div class="text-left space-y-3 text-sm">
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">ชื่อผู้ใช้งาน (Username)</label>
          <input id="swal-username" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="เช่น admin_lpn หรือ admin_5101">
        </div>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">รหัสผ่าน (Password)</label>
          <input id="swal-password" type="password" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="กรอกรหัสผ่าน">
        </div>
        <p class="text-[11px] text-gray-500">แอดมินจังหวัดตั้งต้น: <code>admin_lpn</code> / แอดมินอำเภอ: <code>admin_5101</code> – <code>admin_5108</code></p>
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

  applyRoleUI();
  // รีโหลด Dropdown ตำบลเพื่อให้แอดมินอำเภอเห็นหน่วยพิเศษ (เรือนจำ/ปวช.ลี้)
  populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);

  Swal.fire({ icon: 'success', title: `ยินดีต้อนรับ ${user.full_name}`, timer: 1500, showConfirmButton: false });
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
    // 1. ภาคเรียนทั้งหมด
    const { data: terms } = await db.from('academic_terms').select('*').order('term_id', { ascending: false });
    if (terms && terms.length) {
      allTerms = terms;
      const active = terms.find(t => t.is_active) || terms[0];
      activeTermId = active.term_id;
      activeTermCode = active.term_code;
      renderGlobalTermSelect();
    }

    // 2. รอบรายงานปัจจุบัน
    const { data: rounds } = await db.from('reporting_rounds').select('*').eq('is_active', true).limit(1);
    if (rounds && rounds.length) activeRoundId = rounds[0].round_id;

    // 3. หน่วยงาน 9 แห่ง
    const { data: units } = await db.from('master_units').select('*').order('unit_code');
    if (units) {
      allUnits = units;
      const allUnitHtml = units.map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
      const distOnlyHtml = units.filter(u => u.unit_type === 'district').map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
      document.querySelectorAll('.unit-select').forEach(sel => sel.innerHTML = allUnitHtml);
      document.querySelectorAll('.district-only-select').forEach(sel => sel.innerHTML = distOnlyHtml);
      document.getElementById('quotaDistrictSelect').innerHTML = distOnlyHtml;
    }

    // 4. ตำบลทั้ง 51 แห่ง + เรือนจำ + ปวช.ลี้
    const { data: subs } = await db.from('master_subdistricts').select('*').order('subdistrict_type', { ascending: false }).order('subdistrict_id');
    if (subs) {
      allSubdistricts = subs;
      populateSubdistricts('staff_unit_id', 'staff_subdistrict_id', false);
      populateSubdistricts('student_unit_id', 'student_subdistrict_id', true);
      populateSubdistricts('public_unit_id', 'public_subdistrict_id', false);
    }

    // 5. หลักสูตรทั้งหมด
    await reloadCoursesMaster();

    // 6. ตัวเลือกมาตรฐาน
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
    if (!document.getElementById('page-quotas').classList.contains('hidden')) {
      loadQuotaManagement();
    }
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
    return canSeeSpecial; // แสดง เรือนจำ/ปวช.ลี้ ให้เฉพาะแอดมินอำเภอ/จังหวัดบันทึก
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

// ======================== DASHBOARD ========================
async function loadDashboardData() {
  try {
    // 1. ยอดจบหลักสูตรจาก View
    const { data: viewData } = await db.from('v_export_course_graduates').select('*');
    let totalRec = 0, totalHours = 0;
    let sumStaff = 0, sumPri = 0, sumJun = 0, sumSen = 0, sumVoc = 0, sumPub = 0;

    (viewData || []).forEach(r => {
      sumStaff += Number(r['บุคลากร'] || 0);
      sumPri += Number(r['ประถม'] || 0);
      sumJun += Number(r['ม.ต้น'] || 0);
      sumSen += Number(r['ม.ปลาย'] || 0);
      sumVoc += Number(r['ปวช.'] || 0);
      sumPub += Number(r['ประชาชนทั่วไป'] || 0);
      totalRec += Number(r['รวม'] || 0);
      totalHours += Number(r['ชั่วโมงเรียนรู้'] || 0);
    });

    const { count: certCount } = await db
      .from('learning_records')
      .select('*', { count: 'exact', head: true })
      .not('cert_drive_url', 'is', null)
      .neq('cert_drive_url', '');

    document.getElementById('kpi-total-records').textContent = totalRec.toLocaleString();
    document.getElementById('kpi-total-certs').textContent = (certCount || 0).toLocaleString();
    document.getElementById('kpi-total-hours').textContent = totalHours.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    document.getElementById('grp-staff').textContent = sumStaff.toLocaleString();
    document.getElementById('grp-primary').textContent = sumPri.toLocaleString();
    document.getElementById('grp-junior').textContent = sumJun.toLocaleString();
    document.getElementById('grp-senior').textContent = sumSen.toLocaleString();
    document.getElementById('grp-vocational').textContent = sumVoc.toLocaleString();
    document.getElementById('grp-public').textContent = sumPub.toLocaleString();

    // 2. ยอดเป้าหมายนักศึกษาตามภาคเรียน (Top-Down)
    const { data: recon } = await db.from('v_quota_reconciliation').select('*').eq('term_id', activeTermId);
    let qGrand = 0, qPrison = 0, qNet = 0, qPri = 0, qJun = 0, qSen = 0, qVoc = 0;
    (recon || []).forEach(r => {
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

    // 3. สถานะ DOLE LD & Gemini Enterprise
    const [stfRes, stuRes, pubRes] = await Promise.all([
      db.from('users_staff').select('dole_ld_status, gemini_ent_status').eq('role', 'staff'),
      db.from('learners_students').select('dole_ld_status, gemini_ent_status'),
      db.from('learners_public').select('gemini_ent_status')
    ]);

    let doleCount = 0, gemActive = 0, gemPending = 0;
    [...(stfRes.data || []), ...(stuRes.data || [])].forEach(x => {
      if (x.dole_ld_status === 'registered_consented') doleCount++;
      if (x.gemini_ent_status === 'active' || x.gemini_ent_status === 'pending_activation') gemActive++;
      else if (x.gemini_ent_status === 'collecting_points' || x.gemini_ent_status === 'not_registered') gemPending++;
    });
    (pubRes.data || []).forEach(x => {
      if (x.gemini_ent_status === 'active' || x.gemini_ent_status === 'pending_activation') gemActive++;
      else if (x.gemini_ent_status === 'collecting_points' || x.gemini_ent_status === 'not_registered') gemPending++;
    });

    document.getElementById('kpi-gemini-active').textContent = gemActive.toLocaleString();
    document.getElementById('stat-dole-ld').textContent = `${doleCount.toLocaleString()} คน`;
    document.getElementById('stat-gemini-yes').textContent = `${gemActive.toLocaleString()} คน`;
    document.getElementById('stat-gemini-pending').textContent = `${gemPending.toLocaleString()} คน`;
  } catch (err) {
    console.error('Dashboard load error:', err);
  }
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
  const { value: formVal } = await Swal.fire({
    title: 'เพิ่มภาคเรียนใหม่',
    html: `
      <div class="text-left space-y-3 text-sm">
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">รหัสภาคเรียน (เช่น 1/2570) *</label>
          <input id="swal-term-code" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="1/2570">
        </div>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">ชื่อภาคเรียน *</label>
          <input id="swal-term-name" class="w-full px-3 py-2 border rounded-xl text-sm" placeholder="ภาคเรียนที่ 1 ปีการศึกษา 2570">
        </div>
        <label class="inline-flex items-center gap-2 text-xs text-gray-700 pt-1">
          <input type="checkbox" id="swal-term-active" checked> ตั้งเป็นภาคเรียนปัจจุบันทันที
        </label>
      </div>
    `,
    confirmButtonText: 'บันทึกภาคเรียน',
    confirmButtonColor: '#3D7A68',
    showCancelButton: true,
    cancelButtonText: 'ยกเลิก',
    preConfirm: () => {
      const code = document.getElementById('swal-term-code').value.trim();
      const name = document.getElementById('swal-term-name').value.trim();
      const setActive = document.getElementById('swal-term-active').checked;
      if (!code || !name) {
        Swal.showValidationMessage('กรุณากรอกรหัสและชื่อภาคเรียนให้ครบถ้วน');
        return false;
      }
      return { code, name, setActive };
    }
  });

  if (!formVal) return;

  try {
    if (formVal.setActive) {
      await db.from('academic_terms').update({ is_active: false }).neq('term_id', 0);
    }
    const { error } = await db.from('academic_terms').insert([{
      term_code: formVal.code,
      term_name: formVal.name,
      is_active: formVal.setActive
    }]);
    if (error) throw error;

    await loadMasterData();
    await loadQuotaManagement();
    Swal.fire({ icon: 'success', title: 'เพิ่มภาคเรียนเรียบร้อยแล้ว', confirmButtonColor: '#3D7A68' });
  } catch (err) {
    Swal.fire({ icon: 'error', title: 'ไม่สามารถเพิ่มภาคเรียนได้', text: err.message });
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

  // หากเป็นแอดมินอำเภอ ให้ล็อก Dropdown ไว้ที่อำเภอตัวเองและเปิดแท็บจัดสรรอำเภอได้สะดวก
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
  if (error) {
    Swal.fire({ icon: 'error', title: 'บันทึกไม่สำเร็จ', text: error.message });
    return;
  }

  await loadQuotaManagement();
  await loadDashboardData();
  Swal.fire({ icon: 'success', title: 'บันทึกยอดระดับจังหวัดเรียบร้อย', text: 'อำเภอสามารถเข้ามาจัดสรรยอดลงรายตำบลให้ตรงกับยอดตั้งต้นได้ทันที', confirmButtonColor: '#3D7A68' });
}

async function loadSubdistrictQuotaEditor() {
  const unitId = parseInt(document.getElementById('quotaDistrictSelect').value);
  if (!unitId) return;

  // 1. ดึงยอดที่จังหวัดกำหนดให้อำเภอนี้
  const { data: dq } = await db.from('district_student_quotas').select('*').eq('term_id', activeTermId).eq('unit_id', unitId).maybeSingle();
  currentDistrictTarget = {
    primary: dq ? dq.target_primary : 0,
    junior: dq ? dq.target_junior : 0,
    senior: dq ? dq.target_senior : 0,
    vocational: dq ? dq.target_vocational : 0
  };

  // 2. ดึงรายชื่อตำบล + เรือนจำ / ปวช.ลี้ ในอำเภอนี้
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

  // กลไกเตือนเข้มงวดเมื่อยอดไม่ลงตัวกับที่จังหวัดกำหนด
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
  if (error) {
    Swal.fire({ icon: 'error', title: 'บันทึกไม่สำเร็จ', text: error.message });
    return;
  }

  await loadQuotaManagement();
  await loadDashboardData();
  Swal.fire({ icon: 'success', title: 'บันทึกยอดรายตำบลสำเร็จ!', text: 'ยอดจัดสรรตรงกับที่จังหวัดกำหนดครบทั้ง 4 ระดับชั้นแล้ว', confirmButtonColor: '#3D7A68' });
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
          <div>
            <label class="block font-medium text-gray-600 mb-1">รหัสหลักสูตร (Export Code)</label>
            <input id="mc-code" type="number" class="w-full px-3 py-2 border rounded-xl" value="${existing ? (existing.export_course_code || '') : nextExport}">
          </div>
          <div>
            <label class="block font-medium text-gray-600 mb-1">ประเภท</label>
            <select id="mc-type" class="w-full px-3 py-2 border rounded-xl">
              <option value="หลักสูตรการอบรม" ${existing?.course_type === 'หลักสูตรการอบรม' ? 'selected' : ''}>หลักสูตรการอบรม</option>
              <option value="คลิปสั้น" ${existing?.course_type === 'คลิปสั้น' ? 'selected' : ''}>คลิปสั้น</option>
              <option value="เนื้อหาเรียนรู้" ${existing?.course_type === 'เนื้อหาเรียนรู้' ? 'selected' : ''}>เนื้อหาเรียนรู้</option>
            </select>
          </div>
        </div>
        <div>
          <label class="block font-medium text-gray-600 mb-1">ชื่อหลักสูตร / บทเรียน *</label>
          <input id="mc-name" type="text" class="w-full px-3 py-2 border rounded-xl" value="${existing ? existing.course_name.replace(/"/g, '&quot;') : ''}" placeholder="ระบุชื่อหลักสูตร">
        </div>
        <div>
          <label class="block font-medium text-gray-600 mb-1">รายละเอียด / คำอธิบายหลักสูตร</label>
          <textarea id="mc-desc" rows="2" class="w-full px-3 py-2 border rounded-xl" placeholder="สรุปเนื้อหาสำคัญหรือกลุ่มเป้าหมายของหลักสูตร...">${existing?.description || ''}</textarea>
        </div>
        <div class="grid grid-cols-3 gap-3">
          <div>
            <label class="block font-medium text-gray-600 mb-1">จำนวนบทเรียน</label>
            <input id="mc-lessons" type="number" min="0" class="w-full px-3 py-2 border rounded-xl" value="${existing ? existing.lesson_count : 1}">
          </div>
          <div>
            <label class="block font-medium text-gray-600 mb-1">ชั่วโมงเรียน (ทศนิยม)</label>
            <input id="mc-hours" type="number" step="0.01" min="0" class="w-full px-3 py-2 border rounded-xl" value="${existing ? existing.learning_hours : 1.00}">
          </div>
          <div>
            <label class="block font-medium text-gray-600 mb-1">เวลาเรียน (ข้อความ)</label>
            <input id="mc-dur" type="text" class="w-full px-3 py-2 border rounded-xl" value="${existing?.duration_text || ''}" placeholder="เช่น 1 ชม.">
          </div>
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
  if (existing) {
    ({ error: err } = await db.from('master_courses').update(val).eq('course_id', existing.course_id));
  } else {
    val.course_order = nextOrder;
    ({ error: err } = await db.from('master_courses').insert([val]));
  }

  if (err) {
    Swal.fire({ icon: 'error', title: 'บันทึกหลักสูตรไม่สำเร็จ', text: err.message });
    return;
  }

  await reloadCoursesMaster();
  renderCourseCatalogTable();
  Swal.fire({ icon: 'success', title: 'บันทึกข้อมูลหลักสูตรเรียบร้อยแล้ว', confirmButtonColor: '#3D7A68' });
}

// ======================== SMART MULTI-SELECT & ONBOARDING FORMS ========================
const selectedCoursesMap = { staff: new Set(), student: new Set(), public: new Set() };

function toggleOnboardingGuide(val, guideId) {
  const el = document.getElementById(guideId);
  if (!el) return;
  const needHelp = ['not_registered', 'registered_skipped', 'collecting_points'].includes(val);
  el.classList.toggle('hidden', !needHelp);
}

function toggleCoursePicker(prefix, isRegOnly) {
  document.getElementById(`${prefix}-course-picker-wrap`).classList.toggle('hidden', isRegOnly);
  if (isRegOnly) {
    document.getElementById(`${prefix}-cert-upload-box`).classList.add('hidden');
  } else {
    updateCertUploadVisibility(prefix);
  }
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
          <div class="flex items-center gap-1.5 mt-0.5 text-[10px] text-[#6E7B75]">
            <span>${c.learning_hours} ชม.</span> ${certTag}
          </div>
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
  const isRegOnly = fd.get('reg_only') === 'on';
  const selectedIds = Array.from(selectedCoursesMap[groupType]);

  if (!isRegOnly && selectedIds.length === 0) {
    Swal.fire({ icon: 'warning', title: 'กรุณาเลือกหลักสูตร', text: 'โปรดติ๊กเลือกหลักสูตรที่เรียนจบอย่างน้อย 1 รายการ หรือติ๊กช่อง "ลงทะเบียน AiPASS แล้ว (ยังไม่จบหลักสูตร)"', confirmButtonColor: '#3D7A68' });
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

    let certUrl = null;
    if (!isRegOnly && certFile && certFile.size > 0) {
      const folderMap = { staff: 'บุคลากร', student: 'นักศึกษา', public: 'ประชาชน' };
      certUrl = await uploadCertToDrive(certFile, folderMap[groupType], fullName);
    }

    let learnerRefId = 0;
    let learnerTypeEnum = 'staff';

    if (groupType === 'staff') {
      learnerTypeEnum = 'staff';
      const doleStatus = fd.get('dole_ld_status');
      const gemStatus = fd.get('gemini_ent_status');
      const { data: staffData, error: staffErr } = await db.from('users_staff').insert([{
        username: 'staff_' + Date.now(),
        password_hash: 'temp_init',
        full_name: fullName,
        position: fd.get('position'),
        staff_category: fd.get('staff_category'),
        unit_id: unitId,
        subdistrict_id: subdistrictId,
        aipass_registered: true,
        aipass_score: parseInt(fd.get('aipass_score')) || 0,
        aipass_lessons: parseInt(fd.get('aipass_lessons')) || 0,
        dole_ld_status: doleStatus,
        gemini_ent_status: gemStatus,
        gemini_ent_source: doleStatus === 'registered_consented' ? 'dole_ld' : 'aipass_1000',
        gemini_ent_updated_at: new Date().toISOString()
      }]).select('staff_id').single();
      if (staffErr) throw staffErr;
      learnerRefId = staffData.staff_id;

    } else if (groupType === 'student') {
      const eduLevel = fd.get('education_level');
      const enumMap = { 'ประถม': 'student_primary', 'ม.ต้น': 'student_junior', 'ม.ปลาย': 'student_senior', 'ปวช.': 'student_vocational' };
      learnerTypeEnum = enumMap[eduLevel] || 'student_primary';
      const doleStatus = fd.get('dole_ld_status');
      const { data: stuData, error: stuErr } = await db.from('learners_students').insert([{
        full_name: fullName,
        education_level: eduLevel,
        academic_term: activeTermCode,
        unit_id: unitId,
        subdistrict_id: subdistrictId,
        aipass_registered: true,
        dole_ld_status: doleStatus,
        gemini_ent_status: fd.get('gemini_ent_status'),
        gemini_ent_source: doleStatus === 'registered_consented' ? 'dole_ld' : 'aipass_1000'
      }]).select('student_id').single();
      if (stuErr) throw stuErr;
      learnerRefId = stuData.student_id;

    } else if (groupType === 'public') {
      learnerTypeEnum = 'public';
      const { data: pubData, error: pubErr } = await db.from('learners_public').insert([{
        full_name: fullName,
        gender: fd.get('gender'),
        age: parseInt(fd.get('age')),
        occupation_type: fd.get('occupation_type'),
        occupation_other: fd.get('occupation_other') || null,
        unit_id: unitId,
        subdistrict_id: subdistrictId,
        aipass_registered: true,
        gemini_ent_status: fd.get('gemini_ent_status'),
        gemini_ent_source: 'aipass_1000'
      }]).select('public_id').single();
      if (pubErr) throw pubErr;
      learnerRefId = pubData.public_id;
    }

    // บันทึก learning_records (รองรับทั้งแบบลงทะเบียนอย่างเดียว และแบบติ๊กหลายหลักสูตรในครั้งเดียว)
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
          usage_choice: fd.get('usage_choice'),
          usage_custom: fd.get('usage_custom') || null,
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
          usage_choice: fd.get('usage_choice'),
          usage_custom: fd.get('usage_custom') || null,
          future_interest: fd.get('future_interest') || null
        }));

    const { error: recErr } = await db.from('learning_records').insert(recordsToInsert);
    if (recErr) throw recErr;

    Swal.fire({
      icon: 'success',
      title: 'บันทึกข้อมูลเรียบร้อยแล้ว!',
      text: isRegOnly
        ? 'บันทึกสถานะการลงทะเบียน AiPASS เรียบร้อยแล้ว'
        : `บันทึกผลการจบหลักสูตรจำนวน ${selectedIds.length} หลักสูตรเรียบร้อยแล้ว`,
      confirmButtonColor: '#3D7A68'
    });

    form.reset();
    selectedCoursesMap[groupType].clear();
    document.getElementById(`${groupType}-selected-count`).textContent = '0';
    document.getElementById(`${groupType}-course-picker-wrap`).classList.remove('hidden');
    document.getElementById(`${groupType}-cert-upload-box`).classList.add('hidden');
    renderMultiCourseList(groupType);
    loadDashboardData();

  } catch (err) {
    console.error('Submit error:', err);
    Swal.fire({ icon: 'error', title: 'เกิดข้อผิดพลาด', text: err.message, confirmButtonColor: '#E07A5F' });
  }
}
