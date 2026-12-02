/**
 * ============================================================================
 * BACKEND GOOGLE APPS SCRIPT (Code.gs)
 * Aplikasi : CetakID Kemenag – Sistem Layanan Mandiri & Pengelolaan ID Card
 * Instansi : Kanwil Kementerian Agama Provinsi Kalimantan Selatan
 * ============================================================================
 *
 * PANDUAN DEPLOYMENT:
 * 1. Buka Google Spreadsheet Anda (https://sheets.new).
 * 2. Klik menu "Ekstensi" (Extensions) > "Apps Script".
 * 3. Hapus seluruh kode yang ada, lalu tempelkan (Paste) kode ini ke `Code.gs`.
 * 4. Tekan Ctrl+S (Simpan). Opsional: Jalankan fungsi `setupDatabase()` sekali
 *    dari toolbar atas untuk langsung membuat ke-3 Tab beserta data awalnya,
 *    atau biarkan skrip membuatnya otomatis saat pertama kali diakses.
 * 5. Klik tombol "Terapkan" (Deploy) > "Deployment baru" (New deployment) atau
 *    "Kelola deployment" (Manage deployments) > Edit > "Versi baru" (New version).
 * 6. Pastikan "Jalankan sebagai" (Execute as) = "Saya" (Me) dan
 *    "Siapa yang memiliki akses" (Who has access) = "Siapa saja" (Anyone).
 * 7. Salin URL Web App (`https://script.google.com/macros/s/.../exec`) ke
 *    konstanta `WEB_APP_URL` di file `app.js`.
 * ============================================================================
 */

// Opsional: Isi dengan ID Folder Google Drive jika ingin menyimpan foto ke folder tertentu.
// Jika dikosongkan (""), skrip otomatis membuat folder induk DRIVE_FOLDER_NAME beserta
// 2 subfolder terpisah: `original_photos/` dan `final_photos/`.
const FOLDER_ID = "";
const DRIVE_FOLDER_NAME = "Foto_CetakID_Kemenag_Kalsel";
const SUBFOLDER_ORIGINAL = "original_photos";
const SUBFOLDER_FINAL = "final_photos";

// Nama ke-3 Tab (Sheet) sesuai spesifikasi PRD
const TAB_ANTREAN = "Sheet1";
const TAB_PENGATURAN = "Pengaturan";
const TAB_ADMIN = "Admin";

// Pola validasi NIP 18 digit numerik
const NIP_REGEX = /^[0-9]{18}$/;

/**
 * Fungsi inisialisasi manual maupun otomatis untuk memastikan ke-3 tab
 * (Sheet1, Pengaturan, Admin) tersedia beserta nilai default-nya.
 */
function setupDatabase() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreateAntreanSheet(ss);
  getOrCreatePengaturanSheet(ss);
  getOrCreateAdminSheet(ss);
  return "Basis data 3 Tab (Sheet1, Pengaturan, Admin) berhasil disiapkan.";
}

/**
 * ============================================================================
 * 5.1 ENDPOINT doGet(e)
 * Mengambil seluruh daftar antrean dari `Sheet1` serta data konfigurasi publik
 * dari tab `Pengaturan` (tanpa membocorkan tab `Admin`).
 * Mengembalikan respons JSON: { status: "success", data: [...], config: {...} }
 * ============================================================================
 */
function doGet(e) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheetAntrean = getOrCreateAntreanSheet(ss);
    const sheetPengaturan = getOrCreatePengaturanSheet(ss);
    // Pastikan tab Admin juga terinisialisasi di spreadsheet namun TIDAK dikirim di doGet
    getOrCreateAdminSheet(ss);

    const data = readAntreanData(sheetAntrean);
    const config = readPengaturanData(sheetPengaturan);

    return createJsonResponse({
      status: "success",
      data: data,
      config: config
    });
  } catch (error) {
    return createJsonResponse({
      status: "error",
      message: "Gagal memuat data: " + error.toString()
    });
  }
}

/**
 * ============================================================================
 * 5.2 ENDPOINT doPost(e) Berdasarkan Parameter `action`
 * Mendukung header "Content-Type": "text/plain;charset=utf-8" (Anti-CORS GAS)
 * Actions:
 *   1. "create"              - Pengajuan baru dari pegawai / admin (simpan original_photo & final_photo)
 *   2. "update"              - Edit biodata pegawai, foto, atau status cetak
 *   3. "update_photo_review" - Review foto Admin (simpan final_photo, photo_status, photo_meta)
 *   4. "get_photo_base64"    - Ambil Base64 foto dari Google Drive untuk Download / Proses Ulang Canvas (Anti-CORS)
 *   5. "delete"              - Hapus baris pengajuan berdasarkan nomor tiket
 *   6. "login"               - Autentikasi akun petugas pada tab Admin
 *   7. "save_config"         - Simpan konfigurasi pimpinan & template ke tab Pengaturan
 *   8. "manage_admin"        - Tambah admin, ganti password, aktif/nonaktifkan, hapus admin
 * ============================================================================
 */
function doPost(e) {
  try {
    let payload = {};
    if (e && e.postData && e.postData.contents) {
      try {
        payload = JSON.parse(e.postData.contents);
      } catch (parseErr) {
        payload = e.parameter || {};
      }
    } else if (e && e.parameter) {
      payload = e.parameter;
    }

    const action = sanitizeText(payload.action || "create");
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // ------------------------------------------------------------------------
    // 1. ACTION: "create" (Menerima pengajuan baru dari pegawai)
    // ------------------------------------------------------------------------
    if (action === "create") {
      const sheet = getOrCreateAntreanSheet(ss);

      const tiket = sanitizeText(payload.tiket || payload.id) || generateTicketCode();
      const tanggal = sanitizeText(payload.tanggal || payload.date) || getTodayDateString();
      const nama = sanitizeText(payload.nama || payload.name);
      const nip = sanitizeText(payload.nip).replace(/^'/, "");
      const no_hp = sanitizeText(payload.no_hp || payload.whatsapp || payload.noHp).replace(/^'/, "");
      const unitKerja = sanitizeText(payload.unitKerja || payload.bidang);
      const jabatan = sanitizeText(payload.jabatan);
      const rawFinalFoto = payload.final_photo || payload.foto || payload.photo || "assets/default-avatar.png";
      const rawOriginalFoto = payload.original_photo || "";
      const status = sanitizeText(payload.status) || "Menunggu Verifikasi";

      // Validasi kelengkapan kolom wajib
      if (!nama || !nip || !unitKerja || !jabatan) {
        return createJsonResponse({
          status: "error",
          message: "Seluruh kolom wajib (Nama Lengkap, NIP, Unit Kerja, dan Jabatan) harus diisi."
        });
      }

      // Validasi NIP wajib 18 digit angka
      if (!NIP_REGEX.test(nip)) {
        return createJsonResponse({
          status: "error",
          message: "Format NIP tidak valid! NIP wajib berupa angka numerik tepat 18 digit."
        });
      }

      // Simpan foto asli (jika ada) ke subfolder `original_photos/`
      const storedOriginalPhoto = rawOriginalFoto
        ? processPhotoStorage(rawOriginalFoto, tiket, nip, "original", false)
        : "";

      // Simpan draf/foto final ke subfolder `final_photos/`
      const storedFinalPhoto = processPhotoStorage(rawFinalFoto, tiket, nip, "final", false);

      const isOfficePhoto = (
        !storedFinalPhoto ||
        storedFinalPhoto === "assets/default-avatar.png"
      );

      const photoStatus = sanitizeText(payload.photo_status) || (
        isOfficePhoto ? "Foto di Kantor" : "Menunggu Review"
      );
      const photoMetaJson = normalizePhotoMetaJson(payload.photo_meta, isOfficePhoto ? "office" : "auto");

      // Simpan ke Sheet1 tanpa menggeser struktur Kolom A - I yang sudah ada:
      // A: tiket | B: tanggal | C: nama | D: nip | E: unitKerja | F: jabatan | G: foto (mirror final_photo)
      // H: status | I: no_hp | J: original_photo | K: final_photo | L: photo_status | M: photo_meta
      sheet.appendRow([
        tiket,
        tanggal,
        nama,
        "'" + nip,
        unitKerja,
        jabatan,
        storedFinalPhoto,
        status,
        no_hp ? "'" + no_hp : "",
        storedOriginalPhoto,
        storedFinalPhoto,
        photoStatus,
        photoMetaJson
      ]);

      return createJsonResponse({
        status: "success",
        message: "Pengajuan ID Card berhasil disimpan.",
        data: {
          tiket: tiket,
          tanggal: tanggal,
          nama: nama,
          nip: nip,
          no_hp: no_hp,
          whatsapp: no_hp,
          unitKerja: unitKerja,
          jabatan: jabatan,
          foto: storedFinalPhoto,
          original_photo: storedOriginalPhoto,
          final_photo: storedFinalPhoto,
          photo_status: photoStatus,
          photo_meta: parsePhotoMetaSafe(photoMetaJson),
          status: status
        }
      });
    }

    // ------------------------------------------------------------------------
    // 2. ACTION: "update" / "update_status" / "update_photo_review"
    // ------------------------------------------------------------------------
    if (action === "update" || action === "update_status" || action === "update_photo_review") {
      const sheet = getOrCreateAntreanSheet(ss);
      const targetTiket = sanitizeText(payload.tiket || payload.id);

      if (!targetTiket) {
        return createJsonResponse({
          status: "error",
          message: "Nomor tiket wajib disertakan untuk pembaruan data."
        });
      }

      const rows = sheet.getDataRange().getValues();
      let foundRowIndex = -1;
      let existingRow = null;

      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][0]).trim() === targetTiket) {
          foundRowIndex = i + 1; // 1-indexed di Google Sheets
          existingRow = rows[i];
          break;
        }
      }

      if (foundRowIndex === -1) {
        return createJsonResponse({
          status: "error",
          message: "Data dengan Nomor Tiket " + targetTiket + " tidak ditemukan."
        });
      }

      // 2a. Jika hanya mengubah status cetak utama
      if (action === "update_status" || (action === "update" && payload.status && !payload.nama && !payload.name && !payload.nip && !payload.final_photo && !payload.original_photo && !payload.photo_status)) {
        const newStatus = sanitizeText(payload.status) || String(existingRow[7] || "Menunggu Verifikasi");
        sheet.getRange(foundRowIndex, 8).setValue(newStatus);
        return createJsonResponse({
          status: "success",
          message: "Status cetak berhasil diperbarui menjadi: " + newStatus,
          tiket: targetTiket,
          newStatus: newStatus
        });
      }

      const existingOriginal = String(existingRow[9] || "").trim();
      const existingFinal = String(existingRow[10] || existingRow[6] || "assets/default-avatar.png").trim();
      const existingPhotoStatus = String(existingRow[11] || (existingFinal === "assets/default-avatar.png" ? "Foto di Kantor" : "Menunggu Review")).trim();
      const existingPhotoMeta = String(existingRow[12] || "").trim();

      const nipVal = sanitizeText(payload.nip || String(existingRow[3] || "")).replace(/^'/, "");

      // 2b. Jika aksi khusus Review & Penyesuaian Foto Admin (`update_photo_review`)
      if (action === "update_photo_review") {
        let nextOriginal = existingOriginal;
        if (payload.original_photo !== undefined && String(payload.original_photo).trim() !== "") {
          const incomingOrig = String(payload.original_photo).trim();
          if (incomingOrig !== existingOriginal) {
            nextOriginal = processPhotoStorage(incomingOrig, targetTiket, nipVal, "original", true);
          }
        }

        let nextFinal = existingFinal;
        const incomingFinal = payload.final_photo || payload.foto || payload.photo;
        if (incomingFinal !== undefined && String(incomingFinal).trim() !== "") {
          const trimmedFinal = String(incomingFinal).trim();
          if (trimmedFinal !== existingFinal) {
            nextFinal = processPhotoStorage(trimmedFinal, targetTiket, nipVal, "final", true);
          }
        }

        const nextPhotoStatus = sanitizeText(payload.photo_status) || existingPhotoStatus;
        const nextPhotoMetaJson = payload.photo_meta !== undefined
          ? normalizePhotoMetaJson(payload.photo_meta, "manual")
          : (existingPhotoMeta || normalizePhotoMetaJson(null, "auto"));

        // Sinkronkan Kolom G (foto) dan update Kolom J - M (10..13) tanpa mengubah kolom biodata lain
        sheet.getRange(foundRowIndex, 7).setValue(nextFinal);
        sheet.getRange(foundRowIndex, 10, 1, 4).setValues([[
          nextOriginal,
          nextFinal,
          nextPhotoStatus,
          nextPhotoMetaJson
        ]]);

        return createJsonResponse({
          status: "success",
          message: "Review & foto final berhasil disimpan.",
          data: {
            tiket: targetTiket,
            foto: nextFinal,
            original_photo: nextOriginal,
            final_photo: nextFinal,
            photo_status: nextPhotoStatus,
            photo_meta: parsePhotoMetaSafe(nextPhotoMetaJson)
          }
        });
      }

      // 2c. Pembaruan biodata lengkap dari Modal Edit Admin
      const tanggal = sanitizeText(payload.tanggal || payload.date) || formatDateValue(existingRow[1]);
      const nama = sanitizeText(payload.nama || payload.name) || String(existingRow[2] || "");
      const nip = nipVal;
      const unitKerja = sanitizeText(payload.unitKerja || payload.bidang) || String(existingRow[4] || "");
      const jabatan = sanitizeText(payload.jabatan) || String(existingRow[5] || "");
      const status = sanitizeText(payload.status) || String(existingRow[7] || "Menunggu Verifikasi");
      const no_hp = sanitizeText(
        payload.no_hp !== undefined ? payload.no_hp :
        payload.whatsapp !== undefined ? payload.whatsapp :
        String(existingRow[8] || "")
      ).replace(/^'/, "");

      if (!NIP_REGEX.test(nip)) {
        return createJsonResponse({
          status: "error",
          message: "Format NIP tidak valid! NIP wajib berupa 18 digit angka."
        });
      }

      let storedOriginalPhoto = existingOriginal;
      if (payload.original_photo !== undefined && String(payload.original_photo).trim() !== "") {
        const incomingOrig = String(payload.original_photo).trim();
        if (incomingOrig !== existingOriginal) {
          storedOriginalPhoto = processPhotoStorage(incomingOrig, targetTiket, nip, "original", true);
        }
      }

      let storedFinalPhoto = existingFinal;
      const incomingFinal = payload.final_photo || payload.foto || payload.photo;
      if (incomingFinal && String(incomingFinal).trim() !== existingFinal) {
        storedFinalPhoto = processPhotoStorage(incomingFinal, targetTiket, nip, "final", true);
      }

      const photoStatus = sanitizeText(payload.photo_status) || existingPhotoStatus;
      const photoMetaJson = payload.photo_meta !== undefined
        ? normalizePhotoMetaJson(payload.photo_meta, "auto")
        : (existingPhotoMeta || normalizePhotoMetaJson(null, "auto"));

      // Update kolom B sampai M (Kolom 2 s.d. 13) tanpa menggeser Kolom A - I
      sheet.getRange(foundRowIndex, 2, 1, 12).setValues([[
        tanggal,
        nama,
        "'" + nip,
        unitKerja,
        jabatan,
        storedFinalPhoto,
        status,
        no_hp ? "'" + no_hp : "",
        storedOriginalPhoto,
        storedFinalPhoto,
        photoStatus,
        photoMetaJson
      ]]);

      return createJsonResponse({
        status: "success",
        message: "Biodata dan status pegawai berhasil diperbarui.",
        data: {
          tiket: targetTiket,
          tanggal: tanggal,
          nama: nama,
          nip: nip,
          no_hp: no_hp,
          whatsapp: no_hp,
          unitKerja: unitKerja,
          jabatan: jabatan,
          foto: storedFinalPhoto,
          original_photo: storedOriginalPhoto,
          final_photo: storedFinalPhoto,
          photo_status: photoStatus,
          photo_meta: parsePhotoMetaSafe(photoMetaJson),
          status: status
        }
      });
    }

    // ------------------------------------------------------------------------
    // 2.5 ACTION: "get_photo_base64" (Ambil Base64 foto dari Google Drive - Anti-CORS)
    // Digunakan untuk Download Foto Asli & Proses Ulang Auto-Remove BG di Canvas
    // ------------------------------------------------------------------------
    if (action === "get_photo_base64") {
      let fileId = sanitizeText(payload.file_id || extractDriveFileIdFromUrl(payload.url || ""));
      const targetTiket = sanitizeText(payload.tiket || payload.id);
      const variant = sanitizeText(payload.variant || "original").toLowerCase();

      if (!fileId && targetTiket) {
        const sheet = getOrCreateAntreanSheet(ss);
        const rows = sheet.getDataRange().getValues();
        for (let i = 1; i < rows.length; i++) {
          if (String(rows[i][0]).trim() === targetTiket) {
            const targetUrl = variant === "final"
              ? String(rows[i][10] || rows[i][6] || "").trim()
              : String(rows[i][9] || "").trim();
            if (targetUrl.startsWith("data:image")) {
              return createJsonResponse({
                status: "success",
                dataUrl: targetUrl,
                fileName: targetTiket + "_" + variant + ".png"
              });
            }
            fileId = extractDriveFileIdFromUrl(targetUrl);
            break;
          }
        }
      }

      if (!fileId) {
        return createJsonResponse({
          status: "error",
          message: "ID berkas foto di Google Drive tidak ditemukan."
        });
      }

      try {
        const file = DriveApp.getFileById(fileId);
        const blob = file.getBlob();
        const mimeType = blob.getContentType() || "image/jpeg";
        const base64 = Utilities.base64Encode(blob.getBytes());
        return createJsonResponse({
          status: "success",
          dataUrl: "data:" + mimeType + ";base64," + base64,
          fileName: file.getName(),
          mimeType: mimeType
        });
      } catch (driveErr) {
        return createJsonResponse({
          status: "error",
          message: "Gagal membaca berkas foto dari Google Drive: " + driveErr.toString()
        });
      }
    }

    // ------------------------------------------------------------------------
    // 3. ACTION: "delete" (Menghapus baris pengajuan berdasarkan nomor tiket)
    // ------------------------------------------------------------------------
    if (action === "delete") {
      const sheet = getOrCreateAntreanSheet(ss);
      const targetTiket = sanitizeText(payload.tiket || payload.id);

      if (!targetTiket) {
        return createJsonResponse({
          status: "error",
          message: "Nomor tiket wajib disertakan untuk menghapus data."
        });
      }

      const rows = sheet.getDataRange().getValues();
      let deleted = false;

      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][0]).trim() === targetTiket) {
          sheet.deleteRow(i + 1);
          deleted = true;
          break;
        }
      }

      return createJsonResponse({
        status: deleted ? "success" : "error",
        message: deleted
          ? "Data pengajuan " + targetTiket + " berhasil dihapus."
          : "Nomor tiket " + targetTiket + " tidak ditemukan di basis data."
      });
    }

    // ------------------------------------------------------------------------
    // 4. ACTION: "login" (Verifikasi kredensial pada tab Admin)
    // ------------------------------------------------------------------------
    if (action === "login") {
      const sheetAdmin = getOrCreateAdminSheet(ss);
      const username = sanitizeText(payload.username);
      const password = String(payload.password || "").trim();

      if (!username || !password) {
        return createJsonResponse({
          status: "error",
          message: "Username dan password wajib diisi."
        });
      }

      const rows = sheetAdmin.getDataRange().getValues();
      let matchedAdmin = null;

      for (let i = 1; i < rows.length; i++) {
        const rowId = String(rows[i][0] || "").trim();
        const rowUser = String(rows[i][1] || "").trim();
        const rowPass = String(rows[i][2] || "").trim();
        const rowNama = String(rows[i][3] || "").trim();
        const rowRole = String(rows[i][4] || "Operator").trim();
        const rowStatus = String(rows[i][5] || "Aktif").trim();

        if (rowUser.toLowerCase() === username.toLowerCase() && rowPass === password) {
          if (rowStatus.toLowerCase() !== "aktif") {
            return createJsonResponse({
              status: "error",
              message: "Akun petugas ini telah dinonaktifkan. Hubungi Superadmin."
            });
          }
          matchedAdmin = {
            id_admin: rowId,
            username: rowUser,
            nama_petugas: rowNama,
            role: rowRole,
            status_aktif: rowStatus
          };
          break;
        }
      }

      if (!matchedAdmin) {
        return createJsonResponse({
          status: "error",
          message: "Username atau kata sandi tidak valid!"
        });
      }

      return createJsonResponse({
        status: "success",
        message: "Login berhasil. Selamat datang, " + matchedAdmin.nama_petugas + "!",
        user: matchedAdmin,
        admins: getSanitizedAdminList(sheetAdmin)
      });
    }

    // ------------------------------------------------------------------------
    // 5. ACTION: "save_config" (Simpan pengaturan pimpinan & template kartu)
    // ------------------------------------------------------------------------
    if (action === "save_config") {
      const sheetPengaturan = getOrCreatePengaturanSheet(ss);
      const configUpdates = payload.config || payload;

      const allowedKeys = [
        "nama_pimpinan",
        "nip_pimpinan",
        "jabatan_pimpinan",
        "ttd_pimpinan_url",
        "masa_berlaku",
        "template_aktif",
        "opsi_cetak",
        "rasio_foto",
        "bg_depan_url",
        "bg_belakang_url",
        "aturan_kartu",
        "alamat_kantor_1",
        "alamat_kantor_2",
        "unit_kerja_list"
      ];

      // Validasi NIP Pimpinan jika disertakan
      if (configUpdates.nip_pimpinan !== undefined) {
        const cleanNipPimpinan = sanitizeText(configUpdates.nip_pimpinan).replace(/^'/, "");
        if (cleanNipPimpinan && !NIP_REGEX.test(cleanNipPimpinan)) {
          return createJsonResponse({
            status: "error",
            message: "NIP Pimpinan harus terdiri dari tepat 18 digit angka."
          });
        }
      }

      const dataRange = sheetPengaturan.getDataRange().getValues();
      const keyRowMap = {};
      for (let i = 1; i < dataRange.length; i++) {
        const k = String(dataRange[i][0] || "").trim();
        if (k) keyRowMap[k] = i + 1;
      }

      allowedKeys.forEach(function(key) {
        if (configUpdates[key] !== undefined) {
          let val = String(configUpdates[key]);
          if (key !== "ttd_pimpinan_url" && key !== "bg_depan_url" && key !== "bg_belakang_url") {
            val = val.trim();
          }
          if (key === "nip_pimpinan" && val && !val.startsWith("'")) {
            val = "'" + val;
          }

          if (keyRowMap[key]) {
            sheetPengaturan.getRange(keyRowMap[key], 2).setValue(val);
          } else {
            sheetPengaturan.appendRow([key, val, "Konfigurasi dinamis sistem"]);
          }
        }
      });

      const updatedConfig = readPengaturanData(sheetPengaturan);
      return createJsonResponse({
        status: "success",
        message: "Pengaturan Pimpinan & Template Kartu berhasil disimpan ke Google Sheets.",
        config: updatedConfig
      });
    }

    // ------------------------------------------------------------------------
    // 6. ACTION: "manage_admin" (Kelola akun petugas di tab Admin)
    // ------------------------------------------------------------------------
    if (action === "manage_admin") {
      const sheetAdmin = getOrCreateAdminSheet(ss);
      const subAction = sanitizeText(payload.sub_action || "list");
      const rows = sheetAdmin.getDataRange().getValues();

      // 6a. Ambil daftar admin (tanpa password)
      if (subAction === "list") {
        return createJsonResponse({
          status: "success",
          admins: getSanitizedAdminList(sheetAdmin)
        });
      }

      // 6b. Ganti Password Admin Aktif
      if (subAction === "change_password") {
        const username = sanitizeText(payload.username);
        const oldPassword = String(payload.old_password || "").trim();
        const newPassword = String(payload.new_password || "").trim();

        if (!username || !newPassword || newPassword.length < 6) {
          return createJsonResponse({
            status: "error",
            message: "Kata sandi baru minimal harus 6 karakter."
          });
        }

        for (let i = 1; i < rows.length; i++) {
          const rowUser = String(rows[i][1] || "").trim();
          const rowPass = String(rows[i][2] || "").trim();
          if (rowUser.toLowerCase() === username.toLowerCase()) {
            if (oldPassword && rowPass !== oldPassword) {
              return createJsonResponse({
                status: "error",
                message: "Kata sandi lama yang Anda masukkan tidak sesuai."
              });
            }
            sheetAdmin.getRange(i + 1, 3).setValue(newPassword);
            return createJsonResponse({
              status: "success",
              message: "Kata sandi untuk akun @" + rowUser + " berhasil diperbarui."
            });
          }
        }

        return createJsonResponse({
          status: "error",
          message: "Akun petugas tidak ditemukan."
        });
      }

      // 6c. Tambah Admin Baru (Khusus Superadmin)
      if (subAction === "add") {
        const newUsername = sanitizeText(payload.username).toLowerCase();
        const newPassword = String(payload.password || "").trim();
        const namaPetugas = sanitizeText(payload.nama_petugas);
        const role = sanitizeText(payload.role) === "Superadmin" ? "Superadmin" : "Operator";

        if (!newUsername || !newPassword || !namaPetugas) {
          return createJsonResponse({
            status: "error",
            message: "Nama Petugas, Username, dan Password wajib diisi."
          });
        }

        // Cek duplikasi username
        for (let i = 1; i < rows.length; i++) {
          if (String(rows[i][1] || "").trim().toLowerCase() === newUsername) {
            return createJsonResponse({
              status: "error",
              message: "Username '" + newUsername + "' sudah digunakan. Pilih username lain."
            });
          }
        }

        const nextNum = rows.length;
        const newId = "ADM-" + String(nextNum < 10 ? "0" + nextNum : nextNum) + "-" + Math.floor(10 + Math.random() * 89);

        sheetAdmin.appendRow([
          newId,
          newUsername,
          newPassword,
          namaPetugas,
          role,
          "Aktif"
        ]);

        return createJsonResponse({
          status: "success",
          message: "Akun petugas " + namaPetugas + " (" + role + ") berhasil ditambahkan.",
          admins: getSanitizedAdminList(sheetAdmin)
        });
      }

      // 6d. Nonaktifkan / Aktifkan Admin
      if (subAction === "toggle_status") {
        const targetId = sanitizeText(payload.id_admin);
        const targetUsername = sanitizeText(payload.username);

        for (let i = 1; i < rows.length; i++) {
          const rowId = String(rows[i][0] || "").trim();
          const rowUser = String(rows[i][1] || "").trim();
          if ((targetId && rowId === targetId) || (targetUsername && rowUser === targetUsername)) {
            const currentStatus = String(rows[i][5] || "Aktif").trim();
            const nextStatus = currentStatus === "Aktif" ? "Nonaktif" : "Aktif";
            sheetAdmin.getRange(i + 1, 6).setValue(nextStatus);
            return createJsonResponse({
              status: "success",
              message: "Status akun @" + rowUser + " diubah menjadi " + nextStatus + ".",
              admins: getSanitizedAdminList(sheetAdmin)
            });
          }
        }

        return createJsonResponse({
          status: "error",
          message: "Akun petugas tidak ditemukan."
        });
      }

      // 6e. Hapus Akun Admin
      if (subAction === "delete") {
        const targetId = sanitizeText(payload.id_admin);
        const targetUsername = sanitizeText(payload.username);

        if (rows.length <= 2) {
          return createJsonResponse({
            status: "error",
            message: "Tidak dapat menghapus satu-satunya akun Admin utama."
          });
        }

        for (let i = 1; i < rows.length; i++) {
          const rowId = String(rows[i][0] || "").trim();
          const rowUser = String(rows[i][1] || "").trim();
          if ((targetId && rowId === targetId) || (targetUsername && rowUser === targetUsername)) {
            sheetAdmin.deleteRow(i + 1);
            return createJsonResponse({
              status: "success",
              message: "Akun petugas @" + rowUser + " berhasil dihapus.",
              admins: getSanitizedAdminList(sheetAdmin)
            });
          }
        }

        return createJsonResponse({
          status: "error",
          message: "Akun petugas tidak ditemukan."
        });
      }
    }

    return createJsonResponse({
      status: "error",
      message: "Action tidak dikenali: " + action
    });

  } catch (error) {
    return createJsonResponse({
      status: "error",
      message: "Kesalahan server: " + error.toString()
    });
  }
}

/**
 * ============================================================================
 * HELPER INISIALISASI & PEMBACAAN KE-3 TAB GOOGLE SHEETS
 * ============================================================================
 */

function getOrCreateAntreanSheet(ss) {
  let sheet = ss.getSheetByName(TAB_ANTREAN);
  if (!sheet) {
    sheet = ss.insertSheet(TAB_ANTREAN);
  }

  const expectedHeaders = [
    "tiket",
    "tanggal",
    "nama",
    "nip",
    "unitKerja",
    "jabatan",
    "foto",
    "status",
    "no_hp",
    "original_photo",
    "final_photo",
    "photo_status",
    "photo_meta"
  ];

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(expectedHeaders);
    styleSheetHeader(sheet, expectedHeaders.length);

    sheet.appendRow([
      "KMN-2026-7846",
      "2026-10-15",
      "Rahmat Hidayat, S.Kom, M.M.",
      "'198804122014021003",
      "Sub Bagian Perencanaan, Data & Informasi",
      "Pranata Komputer Ahli Muda",
      "assets/sample_pegawai_setengah_badan.png",
      "Selesai",
      "'081251123456",
      "assets/sample_pegawai_setengah_badan.png",
      "assets/sample_pegawai_setengah_badan.png",
      "Siap Cetak",
      JSON.stringify({ scale: 100, offsetX: 0, offsetY: 0, source: "auto", note: "" })
    ]);
  } else {
    // Lengkapi header kolom tambahan (I - M) tanpa menggeser Kolom A - I yang sudah ada
    let updatedHeader = false;
    for (let colIdx = 9; colIdx <= expectedHeaders.length; colIdx++) {
      const existingVal = String(sheet.getRange(1, colIdx).getValue() || "").trim();
      if (!existingVal) {
        sheet.getRange(1, colIdx).setValue(expectedHeaders[colIdx - 1]);
        updatedHeader = true;
      }
    }
    if (updatedHeader) {
      styleSheetHeader(sheet, expectedHeaders.length);
    }
  }

  return sheet;
}

function getOrCreatePengaturanSheet(ss) {
  let sheet = ss.getSheetByName(TAB_PENGATURAN);
  if (!sheet) {
    sheet = ss.insertSheet(TAB_PENGATURAN);
  }

  if (sheet.getLastRow() === 0) {
    const headers = ["key", "value", "keterangan"];
    sheet.appendRow(headers);
    styleSheetHeader(sheet, headers.length);

    const defaultConfigs = [
      ["nama_pimpinan", "Dr. H. Muhammad Tambrin, M.M.Pd.", "Nama pejabat penandatangan kartu"],
      ["nip_pimpinan", "'196705121994031002", "NIP pejabat penandatangan"],
      ["jabatan_pimpinan", "Kepala Kantor Wilayah", "Jabatan pejabat penandatangan"],
      ["ttd_pimpinan_url", "", "Gambar tanda tangan & stempel transparan (Base64/URL)"],
      ["masa_berlaku", "Selama Menjadi Pegawai", "Masa berlaku kartu identitas"],
      ["template_aktif", "template_1", "Kode tema desain kartu yang aktif (template_1, template_2, template_3)"],
      ["opsi_cetak", "2_sisi", "Mode pencetakan kartu (1_sisi atau 2_sisi)"],
      ["rasio_foto", "3:4", "Rasio proporsional pasfoto (3:4 atau 1:1)"],
      ["bg_depan_url", "", "Gambar latar depan kustom (opsional)"],
      ["bg_belakang_url", "", "Gambar latar belakang kustom (opsional)"],
      ["aturan_kartu", "", "Teks ketentuan di sisi belakang kartu"],
      ["alamat_kantor_1", "Jl. D.I. Panjaitan", "Alamat kantor baris 1"],
      ["alamat_kantor_2", "No. 19 Banjarmasin", "Alamat kantor baris 2"]
    ];

    sheet.getRange(2, 1, defaultConfigs.length, 3).setValues(defaultConfigs);
    sheet.autoResizeColumns(1, 3);
  }

  return sheet;
}

function getOrCreateAdminSheet(ss) {
  let sheet = ss.getSheetByName(TAB_ADMIN);
  if (!sheet) {
    sheet = ss.insertSheet(TAB_ADMIN);
  }

  if (sheet.getLastRow() === 0) {
    const headers = [
      "id_admin",
      "username",
      "password",
      "nama_petugas",
      "role",
      "status_aktif"
    ];
    sheet.appendRow(headers);
    styleSheetHeader(sheet, headers.length);

    sheet.appendRow([
      "ADM-01",
      "admin",
      "kemenag2026",
      "Administrator Utama",
      "Superadmin",
      "Aktif"
    ]);
    sheet.autoResizeColumns(1, headers.length);
  }

  return sheet;
}

function readAntreanData(sheet) {
  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];

  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;

    const tiket = String(row[0] || "").trim();
    const tanggal = formatDateValue(row[1]);
    const nama = String(row[2] || "").trim();
    const nip = String(row[3] || "").replace(/^'/, "").trim();
    const unitKerja = String(row[4] || "").trim();
    const jabatan = String(row[5] || "").trim();
    const legacyFoto = String(row[6] || "assets/default-avatar.png").trim();
    const status = String(row[7] || "Menunggu Verifikasi").trim();
    const no_hp = String(row[8] || "").replace(/^'/, "").trim();
    const originalPhoto = String(row[9] || "").trim();
    const finalPhoto = String(row[10] || legacyFoto || "assets/default-avatar.png").trim();
    const isOffice = (!finalPhoto || finalPhoto === "assets/default-avatar.png");
    const photoStatus = String(row[11] || (isOffice ? "Foto di Kantor" : "Menunggu Review")).trim();
    const photoMeta = parsePhotoMetaSafe(row[12]);

    records.push({
      tiket: tiket,
      tanggal: tanggal,
      nama: nama,
      nip: nip,
      no_hp: no_hp,
      whatsapp: no_hp,
      unitKerja: unitKerja,
      jabatan: jabatan,
      foto: finalPhoto,
      original_photo: originalPhoto,
      final_photo: finalPhoto,
      photo_status: photoStatus,
      photo_meta: photoMeta,
      status: status,
      id: tiket,
      date: tanggal,
      name: nama,
      bidang: unitKerja,
      photo: finalPhoto,
      photoReady: isOffice ? "not_ready" : "ready",
      createdAt: tanggal
    });
  }

  return records;
}

function readPengaturanData(sheet) {
  const rows = sheet.getDataRange().getValues();
  const config = {
    nama_pimpinan: "Dr. H. Muhammad Tambrin, M.M.Pd.",
    nip_pimpinan: "196705121994031002",
    jabatan_pimpinan: "Kepala Kantor Wilayah",
    ttd_pimpinan_url: "",
    masa_berlaku: "Selama Menjadi Pegawai",
    template_aktif: "template_1",
    opsi_cetak: "2_sisi",
    rasio_foto: "3:4",
    bg_depan_url: "",
    bg_belakang_url: "",
    aturan_kartu: "",
    alamat_kantor_1: "Jl. D.I. Panjaitan",
    alamat_kantor_2: "No. 19 Banjarmasin"
  };

  for (let i = 1; i < rows.length; i++) {
    const key = String(rows[i][0] || "").trim();
    let val = String(rows[i][1] !== undefined ? rows[i][1] : "").trim();
    if (key === "nip_pimpinan") {
      val = val.replace(/^'/, "");
    }
    if (key) {
      config[key] = val;
    }
  }

  return config;
}

function getSanitizedAdminList(sheetAdmin) {
  const rows = sheetAdmin.getDataRange().getValues();
  const list = [];
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i][0] && !rows[i][1]) continue;
    list.push({
      id_admin: String(rows[i][0] || "").trim(),
      username: String(rows[i][1] || "").trim(),
      nama_petugas: String(rows[i][3] || "").trim(),
      role: String(rows[i][4] || "Operator").trim(),
      status_aktif: String(rows[i][5] || "Aktif").trim()
    });
  }
  return list;
}

function getOrCreateRootPhotoFolder() {
  if (FOLDER_ID) {
    return DriveApp.getFolderById(FOLDER_ID);
  }
  const folders = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(DRIVE_FOLDER_NAME);
}

function getOrCreatePhotoSubfolder(subfolderName) {
  const root = getOrCreateRootPhotoFolder();
  const subs = root.getFoldersByName(subfolderName);
  return subs.hasNext() ? subs.next() : root.createFolder(subfolderName);
}

/**
 * Seluruh foto unggahan Base64 konsisten disimpan ke Google Drive pada 2 subfolder terpisah:
 * - `original_photos/` -> <TIKET>_<NIP>_original.<ext>
 * - `final_photos/`    -> <TIKET>_<NIP>_final.<ext>
 */
function processPhotoStorage(photoData, tiket, nip, variant, isReplacement) {
  const isOrig = (variant === "original");
  if (!photoData) return isOrig ? "" : "assets/default-avatar.png";
  const strPhoto = String(photoData).trim();

  if (!strPhoto.startsWith("data:image")) {
    return strPhoto;
  }

  const driveUrl = saveBase64ToDrive(strPhoto, tiket, nip, variant, isReplacement);
  if (driveUrl) return driveUrl;

  // Fallback jika Drive gagal sementara dan ukuran muat di sel Sheets
  return strPhoto.length < 49000 ? strPhoto : (isOrig ? "" : "assets/default-avatar.png");
}

function saveBase64ToDrive(base64Data, tiket, nip, variant, isReplacement) {
  try {
    const subfolderName = (variant === "original") ? SUBFOLDER_ORIGINAL : SUBFOLDER_FINAL;
    const folder = getOrCreatePhotoSubfolder(subfolderName);

    const matches = base64Data.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!matches || matches.length < 3) return "";

    const contentType = matches[1];
    const bytes = Utilities.base64Decode(matches[2]);
    let ext = ".jpg";
    if (contentType.indexOf("png") !== -1) ext = ".png";
    else if (contentType.indexOf("webp") !== -1) ext = ".webp";

    const safeTiket = String(tiket || "TIKET").replace(/[^a-zA-Z0-9_-]/g, "_");
    const safeNip = String(nip || "NIP").replace(/[^0-9]/g, "") || "NIP";
    const suffix = (variant === "original") ? "original" : "final";
    const revisionTag = isReplacement ? ("_" + String(new Date().getTime()).slice(-5)) : "";
    const fileName = safeTiket + "_" + safeNip + "_" + suffix + revisionTag + ext;

    const blob = Utilities.newBlob(bytes, contentType, fileName);
    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

    // Format URL thumbnail Google Drive resolusi tinggi yang andal di tag <img> browser modern
    return "https://drive.google.com/thumbnail?id=" + file.getId() + "&sz=w1200";
  } catch (err) {
    Logger.log("Gagal unggah ke Drive (" + variant + "): " + err.toString());
    return "";
  }
}

function extractDriveFileIdFromUrl(url) {
  if (!url) return "";
  const str = String(url).trim();
  const idParam = str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idParam && idParam[1]) return idParam[1];
  const pathMatch = str.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (pathMatch && pathMatch[1]) return pathMatch[1];
  return "";
}

function normalizePhotoMetaJson(rawMeta, defaultSource) {
  const parsed = parsePhotoMetaSafe(rawMeta);
  if (!parsed.source) {
    parsed.source = defaultSource || "auto";
  }
  return JSON.stringify(parsed);
}

function parsePhotoMetaSafe(rawMeta) {
  const defaults = { scale: 100, offsetX: 0, offsetY: 0, source: "auto", note: "" };
  if (!rawMeta) return defaults;
  let obj = rawMeta;
  if (typeof rawMeta === "string") {
    try {
      obj = JSON.parse(rawMeta);
    } catch (e) {
      return defaults;
    }
  }
  if (!obj || typeof obj !== "object") return defaults;
  return {
    scale: Number(obj.scale) || 100,
    offsetX: Number(obj.offsetX) || 0,
    offsetY: Number(obj.offsetY) || 0,
    source: String(obj.source || "auto").trim(),
    note: String(obj.note || "").trim()
  };
}

function sanitizeText(val) {
  if (val === null || val === undefined) return "";
  return String(val).trim();
}

function generateTicketCode() {
  const randomDigits = Math.floor(1000 + Math.random() * 9000);
  return "KMN-2026-" + randomDigits;
}

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + d;
}

function formatDateValue(val) {
  if (!val) return getTodayDateString();
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, "0");
    const d = String(val.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }
  return String(val).trim();
}

function styleSheetHeader(sheet, numCols) {
  const headerRange = sheet.getRange(1, 1, 1, numCols);
  headerRange.setBackground("#0b5742");
  headerRange.setFontColor("#ffffff");
  headerRange.setFontWeight("bold");
  headerRange.setHorizontalAlignment("center");
  sheet.setFrozenRows(1);
}

function createJsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
