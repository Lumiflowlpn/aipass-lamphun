// เชื่อมต่อ Supabase
const db = window.supabase.createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_KEY);

let allCourses = [];
let graduatesData = [];
let activeRoundId = 1;

// เริ่มต้นระบบเมื่อโหลดหน้าเว็บ
document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  setupMobileSidebar();
  await loadMasterData();
  await loadDashboardData();
});

// จัดการเมนูบนมือถือ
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

// สลับหน้าจอ (Single Page App)
function switchPage(pageId) {
  document.querySelectorAll('.page-section').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));

  const target = document.getElementById(`page-${pageId}`);
  const nav = document.getElementById(`nav-${pageId}`);
  if (target) target.classList.remove('hidden');
  if (nav) nav.classList.add('active');

  // ปิด Sidebar บนมือถืออัตโนมัติ
  document.getElementById('sidebar').classList.add('-translate-x-full');
  document.getElementById('sidebarOverlay').classList.add('hidden');

  if (pageId === 'dashboard') loadDashboardData();
  if (pageId === 'graduates') loadGraduatesTable();
}

// โหลดข้อมูลตั้งต้น (รอบรายงาน, 9 หน่วยงาน, 146 หลักสูตร, ตัวเลือกมาตรฐาน)
async function loadMasterData() {
  try {
    // 1. รอบรายงานปัจจุบัน
    const { data: rounds } = await db.from('reporting_rounds').select('*').eq('is_active', true).limit(1);
    if (rounds && rounds.length > 0) activeRoundId = rounds[0].round_id;

    // 2. หน่วยงาน 9 แห่ง
    const { data: units } = await db.from('master_units').select('*').order('unit_id');
    if (units) {
      const unitHtml = units.map(u => `<option value="${u.unit_id}">${u.unit_name}</option>`).join('');
      document.querySelectorAll('.unit-select').forEach(sel => sel.innerHTML = unitHtml);
    }

    // 3. หลักสูตรที่เปิดรายงาน
    const { data: courses } = await db.from('master_courses').select('*').eq('is_reportable', true).order('course_order');
    if (courses) {
      allCourses = courses;
      renderCourseOptions(courses);
      document.getElementById('kpi-total-courses').textContent = courses.length;
    }

    // 4. ตัวเลือกมาตรฐาน (การใช้ประโยชน์ & อาชีพ)
    const { data: options } = await db.from('master_options').select('*').eq('is_active', true).order('sort_order');
    if (options) {
      const usageHtml = options.filter(o => o.category === 'usage').map(o => `<option value="${o.option_label}">${o.option_label}</option>`).join('');
      const occHtml = options.filter(o => o.category === 'occupation').map(o => `<option value="${o.option_label}">${o.option_label}</option>`).join('');
      document.querySelectorAll('.usage-select').forEach(sel => sel.innerHTML = usageHtml);
      document.querySelectorAll('.occupation-select').forEach(sel => sel.innerHTML = occHtml);
    }
  } catch (err) {
    console.error('Error loading master data:', err);
  }
}

function renderCourseOptions(courses, targetSelectId = null) {
  const html = courses.map(c =>
    `<option value="${c.course_id}">[${c.export_course_code || c.course_order}] ${c.course_name} (${c.learning_hours} ชม.)</option>`
  ).join('');
  if (targetSelectId) {
    document.getElementById(targetSelectId).innerHTML = html;
  } else {
    document.querySelectorAll('.course-select').forEach(sel => sel.innerHTML = html);
  }
}

// ค้นหาหลักสูตรแบบ Real-time ในฟอร์ม
function filterCourseSelect(inputEl, selectId) {
  const keyword = inputEl.value.toLowerCase().trim();
  const filtered = allCourses.filter(c => c.course_name.toLowerCase().includes(keyword));
  renderCourseOptions(filtered, selectId);
}

// โหลดข้อมูลหน้า Dashboard
async function loadDashboardData() {
  try {
    const { data: viewData, error } = await db.from('v_export_course_graduates').select('*');
    if (error) throw error;

    let totalRec = 0, totalHours = 0;
    let sumStaff = 0, sumPri = 0, sumJun = 0, sumSen = 0, sumPub = 0;

    viewData.forEach(row => {
      sumStaff += Number(row['บุคลากร'] || 0);
      sumPri   += Number(row['ประถม'] || 0);
      sumJun   += Number(row['ม.ต้น'] || 0);
      sumSen   += Number(row['ม.ปลาย'] || 0);
      sumPub   += Number(row['ประชาชนทั่วไป'] || 0);
      totalRec += Number(row['รวม'] || 0);
      totalHours += Number(row['ชั่วโมงเรียนรู้'] || 0);
    });

    // นับจำนวนใบรับรองที่แนบลิงก์แล้ว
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
    document.getElementById('grp-public').textContent = sumPub.toLocaleString();
  } catch (err) {
    console.error('Dashboard error:', err);
  }
}

// โหลดตารางจำนวนผู้จบหลักสูตร (สำหรับดูและ Export Excel)
async function loadGraduatesTable() {
  try {
    const { data, error } = await db.from('v_export_course_graduates').select('*');
    if (error) throw error;
    graduatesData = data || [];
    renderGraduatesTable(graduatesData);
  } catch (err) {
    console.error('Graduates table error:', err);
  }
}

function renderGraduatesTable(rows) {
  const tbody = document.getElementById('graduatesTableBody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center py-8 text-[#6E7B75]">ไม่พบข้อมูลหลักสูตร</td></tr>';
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
      <td class="px-3 py-2.5 text-center">${r['ประชาชนทั่วไป']}</td>
      <td class="px-3 py-2.5 text-center font-bold text-[#2C5C4E]">${r['รวม']}</td>
    </tr>
  `).join('');
}

function filterGraduatesTable() {
  const kw = document.getElementById('searchGraduatesInput').value.toLowerCase().trim();
  const filtered = graduatesData.filter(r => (r['หลักสูตร'] || '').toLowerCase().includes(kw));
  renderGraduatesTable(filtered);
}

// ส่งออกไฟล์ Excel ตรงตามแบบฟอร์มส่วนกลาง 100%
function exportExcelCentralForm() {
  if (!graduatesData.length) {
    Swal.fire('ไม่พบข้อมูล', 'กรุณารอโหลดข้อมูลตารางสักครู่', 'warning');
    return;
  }
  const exportRows = graduatesData.map(r => ({
    'รหัสหลักสูตร': r['รหัสหลักสูตร'],
    'หลักสูตร': r['หลักสูตร'],
    'ประเภท': r['ประเภท'],
    'บุคลากร': r['บุคลากร'],
    'ประถม': r['ประถม'],
    'ม.ต้น': r['ม.ต้น'],
    'ม.ปลาย': r['ม.ปลาย'],
    'ประชาชนทั่วไป': r['ประชาชนทั่วไป']
  }));

  const ws = XLSX.utils.json_to_sheet(exportRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'ผู้จบหลักสูตร');
  XLSX.writeFile(wb, 'แบบฟอร์มผู้จบหลักสูตร_จังหวัดลำพูน.xlsx');
}

// ฟังก์ชันอัปโหลดไฟล์ใบรับรองเข้า Google Drive ผ่าน Google Apps Script
async function uploadCertToDrive(file, folderGroup, ownerName) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const base64Data = reader.result.split(',')[1];
        const safeName = `${folderGroup}_${ownerName}_${Date.now()}_${file.name}`;
        const response = await fetch(APP_CONFIG.GAS_UPLOAD_URL, {
          method: 'POST',
          body: JSON.stringify({
            fileData: base64Data,
            fileName: safeName,
            mimeType: file.type,
            folderGroup: folderGroup
          })
        });
        const resJson = await response.json();
        if (resJson.status === 'success') {
          resolve(resJson.url);
        } else {
          reject(new Error(resJson.message || 'อัปโหลดไฟล์ไม่สำเร็จ'));
        }
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ได้'));
    reader.readAsDataURL(file);
  });
}

// บันทึกข้อมูลรายงาน (รองรับทั้ง 3 กลุ่ม)
async function submitReport(event, groupType) {
  event.preventDefault();
  const form = event.target;
  const fd = new FormData(form);

  Swal.fire({
    title: 'กำลังบันทึกข้อมูล...',
    text: 'หากมีการแนบใบรับรอง ระบบกำลังส่งไฟล์เข้า Google Drive หน่วยงาน',
    allowOutsideClick: false,
    didOpen: () => Swal.showLoading()
  });

  try {
    const fullName = fd.get('full_name').trim();
    const unitId = parseInt(fd.get('unit_id'));
    const courseId = parseInt(fd.get('course_id'));
    const certFile = fd.get('cert_file');

    // 1. อัปโหลดใบรับรองไป Google Drive (ถ้ามีแนบไฟล์)
    let certUrl = null;
    if (certFile && certFile.size > 0) {
      const folderMap = { staff: 'บุคลากร', student: 'นักศึกษา', public: 'ประชาชน' };
      certUrl = await uploadCertToDrive(certFile, folderMap[groupType], fullName);
    }

    // 2. บันทึกข้อมูลผู้เรียนและรับ Ref ID
    let learnerRefId = 0;
    let learnerTypeEnum = 'staff';

    if (groupType === 'staff') {
      learnerTypeEnum = 'staff';
      const tempUser = 'staff_' + Date.now();
      const { data: staffData, error: staffErr } = await db.from('users_staff').insert([{
        username: tempUser,
        password_hash: 'temp_init',
        full_name: fullName,
        position: fd.get('position'),
        unit_id: unitId
      }]).select('staff_id').single();
      if (staffErr) throw staffErr;
      learnerRefId = staffData.staff_id;

    } else if (groupType === 'student') {
      const eduLevel = fd.get('education_level');
      learnerTypeEnum = eduLevel === 'ประถม' ? 'student_primary' : (eduLevel === 'ม.ต้น' ? 'student_junior' : 'student_senior');
      const { data: stuData, error: stuErr } = await db.from('learners_students').insert([{
        full_name: fullName,
        education_level: eduLevel,
        academic_term: '2/2569',
        unit_id: unitId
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
        unit_id: unitId
      }]).select('public_id').single();
      if (pubErr) throw pubErr;
      learnerRefId = pubData.public_id;
    }

    // 3. บันทึกผลการจบหลักสูตรลงตาราง learning_records
    const { error: recErr } = await db.from('learning_records').insert([{
      round_id: activeRoundId,
      learner_type: learnerTypeEnum,
      learner_ref_id: learnerRefId,
      unit_id: unitId,
      course_id: courseId,
      cert_drive_url: certUrl,
      usage_choice: fd.get('usage_choice'),
      usage_custom: fd.get('usage_custom') || null,
      future_interest: fd.get('future_interest') || null
    }]);
    if (recErr) throw recErr;

    Swal.fire({
      icon: 'success',
      title: 'บันทึกข้อมูลสำเร็จ!',
      text: certUrl ? 'อัปโหลดใบรับรองเข้า Google Drive และบันทึกข้อมูลเรียบร้อยแล้ว' : 'บันทึกข้อมูลลงระบบเรียบร้อยแล้ว',
      confirmButtonColor: '#3D7A68'
    });

    form.reset();
    loadDashboardData();

  } catch (err) {
    console.error('Submit error:', err);
    Swal.fire({
      icon: 'error',
      title: 'เกิดข้อผิดพลาด',
      text: err.message || 'ไม่สามารถบันทึกข้อมูลได้ กรุณาตรวจสอบการตั้งค่า config.js',
      confirmButtonColor: '#E07A5F'
    });
  }
}
