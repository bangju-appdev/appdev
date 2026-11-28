// ==========================================
// 1. 환경 설정
// ==========================================
var DB_SHEET_NAME = "Reserve_DB"; // 시트 탭 이름 확인
/** Key / Value / 설명 형식 — MAX_HOURS, OPEN_DAYS, LOCATIONS, HOUR_TERM, MASTERPW
 *  HOUR_TERM: 30 또는 60 (달력 칸·시작/종료 간격, 분). 그 외는 60.
 */
var CONFIG_SHEET_NAME = "Config";

var CACHE_LIST_KEY_ = "rr_list_v3";
var CACHE_CFG_KEY_ = "rr_cfg_v1";
var CACHE_LIST_SEC_ = 30;
var CACHE_CFG_SEC_ = 300;

// ==========================================
// CORS: 브라우저 fetch용 (런타임 미지원 시 무시)
// ==========================================
function withCors_(output) {
  try {
    if (output && typeof output.setHeaders === "function") {
      return output.setHeaders({
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Accept, Cache-Control, Pragma, X-Requested-With",
        "Access-Control-Max-Age": "3600",
      });
    }
  } catch (ignore) {}
  return output;
}

/** 스프레드시트용 타임존 문자열 (Utilities.formatDate 두 번째 인자) */
function timezoneString_(ss) {
  return String(
    (ss && ss.getSpreadsheetTimeZone && ss.getSpreadsheetTimeZone()) ||
      Session.getScriptTimeZone() ||
      "Asia/Seoul"
  ).trim() || "Asia/Seoul";
}

function formatReservationPhone_(phone) {
  var formattedPhone = phone;
  if (formattedPhone && formattedPhone.toString().startsWith("0")) {
    formattedPhone = "'" + formattedPhone;
  } else if (
    formattedPhone &&
    !formattedPhone.toString().startsWith("0") &&
    formattedPhone.toString().length >= 9
  ) {
    formattedPhone = "'0" + formattedPhone;
  }
  return formattedPhone;
}

/** 종료 시간 셀 → JSON용 'HH:mm' 문자열 */
function endTimeToHHmm_(cellVal, tzStr) {
  if (
    Object.prototype.toString.call(cellVal) === "[object Date]" &&
    !isNaN(cellVal.getTime())
  ) {
    return Utilities.formatDate(cellVal, tzStr, "HH:mm");
  }
  return String(cellVal != null ? cellVal : "");
}

/** Config 시트 기본값(Key 컬럼 매칭 실패 시) */
var CONFIG_DEFAULTS_ = {
  maxHours: 3,
  openDays: 14,
  hourTerm: 60,
  locations: ["다목적실", "유아예배실 1", "유아예배실 2"],
};

function cache_() {
  return CacheService.getScriptCache();
}

function invalidateListCache_() {
  try {
    cache_().remove(CACHE_LIST_KEY_);
  } catch (ignore) {}
}

function configKeyNorm_(key) {
  return String(key || "")
    .trim()
    .toUpperCase()
    .replace(/[\s_-]/g, "");
}

function getConfigCached_() {
  try {
    var raw = cache_().get(CACHE_CFG_KEY_);
    if (raw) return JSON.parse(raw);
  } catch (ignore) {}
  var cfg = getConfig_();
  try {
    cache_().put(CACHE_CFG_KEY_, JSON.stringify(cfg), CACHE_CFG_SEC_);
  } catch (ignore) {}
  return cfg;
}

/**
 * Config 시트에서 공개 설정 로드 (열 A=Key, B=Value).
 * MASTERPW는 여기에 넣지 않음(브라우저 getConfig 응답에 노출 방지).
 * 반환: { maxHours, openDays, hourTerm, locations }
 * hourTerm: Config HOUR_TERM (30 또는 60). 그 외는 60.
 */
function getConfig_() {
  var out = {
    maxHours: CONFIG_DEFAULTS_.maxHours,
    openDays: CONFIG_DEFAULTS_.openDays,
    hourTerm: CONFIG_DEFAULTS_.hourTerm,
    locations: CONFIG_DEFAULTS_.locations.slice(),
  };
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName(CONFIG_SHEET_NAME);
    if (!sh) return out;
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      var key = configKeyNorm_(data[r][0]);
      var val = data[r][1];
      if (key === "MAXHOURS") {
        var h = parseInt(val, 10);
        if (!isNaN(h) && h >= 1 && h <= 24) out.maxHours = h;
      } else if (key === "OPENDAYS") {
        var d = parseInt(val, 10);
        if (!isNaN(d) && d >= 1 && d <= 366) out.openDays = d;
      } else if (key === "HOURTERM") {
        var t = parseInt(val, 10);
        if (t === 30 || t === 60) out.hourTerm = t;
      } else if (key === "LOCATIONS") {
        var list = String(val || "")
          .split(/[,，、]/)
          .map(function (s) {
            return String(s).trim();
          })
          .filter(function (s) {
            return s.length > 0;
          });
        if (list.length > 0) out.locations = list;
      }
    }
  } catch (ignore) {}
  return out;
}

/**
 * Config 시트의 MASTERPW (관리자 마스터 비밀번호).
 * 이 값을 입력하면 상세조회/수정/취소가 무조건 통과.
 * 비어 있으면 관리자 우회 없음(예약 건별 비밀번호만 유효).
 */
function getMasterPassword_() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName(CONFIG_SHEET_NAME);
    if (!sh) return "";
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      var key = String(data[r][0] || "").trim().toUpperCase();
      if (key === "MASTERPW") {
        return String(data[r][1] != null ? data[r][1] : "").trim();
      }
    }
  } catch (ignore) {}
  return "";
}

/**
 * 예약 건 비밀번호 또는 Config MASTERPW와 일치하면 true.
 */
function isPasswordAuthorized_(inputPassword, rowPassword) {
  var input = String(inputPassword != null ? inputPassword : "");
  var rowPw = String(rowPassword != null ? rowPassword : "");
  if (input === rowPw && input !== "") return true;
  var master = getMasterPassword_();
  if (master && input === master) return true;
  return false;
}

/** 편집기 실행·테스트용 (MASTERPW 미포함) */
function getConfig() {
  return getConfig_();
}

/** 신규 예약·수정 시 최대 허용 길이(분) */
function maxReservationSpanMinutes_() {
  var c = getConfigCached_();
  var h = Number(c.maxHours);
  if (isNaN(h) || h < 1) h = CONFIG_DEFAULTS_.maxHours;
  if (h > 24) h = 24;
  return Math.round(h * 60);
}

/** 신규 저장 시 장소가 Config 목록에 있는지 */
function placeAllowed_(placeStr) {
  var cfg = getConfigCached_();
  var p = String(placeStr || "").trim();
  var locs = cfg.locations || [];
  for (var i = 0; i < locs.length; i++) {
    if (String(locs[i]).trim() === p) return true;
  }
  return false;
}

/** 브라우저가 POST 전에 보내는 OPTIONS(프리플라이트) 처리 */
function doOptions() {
  return withCors_(
    ContentService.createTextOutput("").setMimeType(ContentService.MimeType.TEXT)
  );
}

// ==========================================
// 2. 저장 / 상세조회 / 취소 / 수정 / 중복체크 (POST 방식)
// ==========================================
function doPost(e) {
  try {
    var params = e.parameter;
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(DB_SHEET_NAME);
    if (!sheet) {
      return withCors_(
        ContentService.createTextOutput("Error: Sheet not found").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }
    var data = sheet.getDataRange().getValues();

    /** 반드시 getDetail 이전에 정의 — formatDate의 timeZone은 String만 허용 */
    var tz = timezoneString_(ss);

    // --- [모드 A: 상세조회 (getDetail)] ---
    if (params.mode === "getDetail") {
      for (var i = 1; i < data.length; i++) {
        if (data[i][0] == params.id) {
          if (isPasswordAuthorized_(params.password, data[i][9])) {
            return withCors_(
              ContentService.createTextOutput(
                JSON.stringify({
                  phone: data[i][7],
                  purpose: data[i][8],
                  name: data[i][5],
                  group: data[i][6],
                  endTime: endTimeToHHmm_(data[i][4], tz),
                })
              ).setMimeType(ContentService.MimeType.JSON)
            );
          }
        }
      }
      return withCors_(
        ContentService.createTextOutput("AuthFail").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }

    // --- [모드 B: 예약 취소 (cancel)] ---
    if (params.mode === "cancel") {
      var targetRow = -1;
      for (var j = 1; j < data.length; j++) {
        if (data[j][0] == params.id) {
          if (isPasswordAuthorized_(params.password, data[j][9])) {
            targetRow = j + 1;
            break;
          }
        }
      }
      if (targetRow !== -1) {
        sheet.getRange(targetRow, 12).setValue("Y");
        invalidateListCache_();
        return withCors_(
          ContentService.createTextOutput("CancelSuccess").setMimeType(
            ContentService.MimeType.TEXT
          )
        );
      }
      return withCors_(
        ContentService.createTextOutput("AuthFail").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }

    // --- [모드 C: 예약 수정 (update)] ---
    if (params.mode === "update") {
      var rowIdx = -1;
      for (var k = 1; k < data.length; k++) {
        if (data[k][0] == params.id) {
          if (isPasswordAuthorized_(params.password, data[k][9])) {
            rowIdx = k;
            break;
          }
        }
      }
      if (rowIdx === -1) {
        return withCors_(
          ContentService.createTextOutput("AuthFail").setMimeType(
            ContentService.MimeType.TEXT
          )
        );
      }

      var placeLocked = String(data[rowIdx][1] || "").trim();
      var dateLocked = data[rowIdx][2];
      var startLocked = data[rowIdx][3];

      var sheetStartMin = reservationTimeToMinutes_(startLocked, tz);
      var newStartMin = reservationTimeToMinutes_(params.startTime, tz);
      if (isNaN(newStartMin)) newStartMin = sheetStartMin;
      var newEndMin = reservationTimeToMinutes_(params.endTime, tz);
      if (isNaN(newEndMin) || isNaN(newStartMin) || newEndMin <= newStartMin) {
        return withCors_(
          ContentService.createTextOutput("Error: Invalid time range").setMimeType(
            ContentService.MimeType.TEXT
          )
        );
      }
      if (newEndMin - newStartMin > maxReservationSpanMinutes_()) {
        return withCors_(
          ContentService.createTextOutput(
            "Error: Exceeds max reservation span"
          ).setMimeType(ContentService.MimeType.TEXT)
        );
      }
      var termUp = Number(getConfigCached_().hourTerm) || 60;
      if (termUp !== 30 && termUp !== 60) termUp = 60;
      if (newStartMin !== sheetStartMin && newStartMin % termUp !== 0) {
        return withCors_(
          ContentService.createTextOutput("Error: Invalid time grid").setMimeType(
            ContentService.MimeType.TEXT
          )
        );
      }
      var startToWrite = String(params.startTime || "").trim();
      if (!startToWrite) {
        startToWrite =
          Object.prototype.toString.call(startLocked) === "[object Date]" &&
          !isNaN(startLocked.getTime())
            ? Utilities.formatDate(startLocked, tz, "HH:mm")
            : String(startLocked);
      }

      var dateParam = "";
      if (
        Object.prototype.toString.call(dateLocked) === "[object Date]" &&
        !isNaN(dateLocked.getTime())
      ) {
        dateParam = Utilities.formatDate(dateLocked, tz, "yyyy-MM-dd");
      } else {
        var s0 = String(dateLocked).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s0)) {
          dateParam = s0;
        } else {
          var d0 = new Date(s0);
          dateParam = isNaN(d0.getTime())
            ? ""
            : Utilities.formatDate(d0, tz, "yyyy-MM-dd");
        }
      }
      if (!dateParam) {
        return withCors_(
          ContentService.createTextOutput("Error: Invalid row date").setMimeType(
            ContentService.MimeType.TEXT
          )
        );
      }
      var dateToWrite = String(params.date || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateToWrite)) dateToWrite = dateParam;

      var isConflictUpdate = data.slice(1).some(function (row) {
        if (String(row[11]) === "Y") return false;
        if (String(row[0]) == params.id) return false;
        if (String(row[1]).trim() !== placeLocked) return false;
        if (!reservationDateMatches_(row[2], dateToWrite, tz)) return false;
        var exStartMin = reservationTimeToMinutes_(row[3], tz);
        var exEndMin = reservationTimeToMinutes_(row[4], tz);
        if (isNaN(exStartMin) || isNaN(exEndMin) || exEndMin <= exStartMin)
          return false;
        return intervalsOverlapMinutes_(
          newStartMin,
          newEndMin,
          exStartMin,
          exEndMin
        );
      });
      if (isConflictUpdate) {
        return withCors_(
          ContentService.createTextOutput("Conflict").setMimeType(
            ContentService.MimeType.TEXT
          )
        );
      }

      var formattedPhoneUp = formatReservationPhone_(params.phone);
      var sheetRow = rowIdx + 1;
      sheet.getRange(sheetRow, 3, 1, 7).setValues([
        [
          dateToWrite,
          startToWrite,
          params.endTime,
          params.name,
          params.group,
          formattedPhoneUp,
          params.purpose,
        ],
      ]);
      invalidateListCache_();
      return withCors_(
        ContentService.createTextOutput("UpdateSuccess").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }

    // --- [모드 D: 신규 예약 저장 (기본)] ---
    var placeNew = String(params.place || "").trim();
    if (!placeAllowed_(placeNew)) {
      return withCors_(
        ContentService.createTextOutput("Error: Invalid place").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }
    var dateNew = String(params.date || "").trim();
    var newStartMin = reservationTimeToMinutes_(params.startTime, tz);
    var newEndMin = reservationTimeToMinutes_(params.endTime, tz);
    if (isNaN(newStartMin) || isNaN(newEndMin) || newEndMin <= newStartMin) {
      return withCors_(
        ContentService.createTextOutput("Error: Invalid time range").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }
    if (newEndMin - newStartMin > maxReservationSpanMinutes_()) {
      return withCors_(
        ContentService.createTextOutput(
          "Error: Exceeds max reservation span"
        ).setMimeType(ContentService.MimeType.TEXT)
      );
    }
    var term = Number(getConfigCached_().hourTerm) || 60;
    if (term !== 30 && term !== 60) term = 60;
    if (newStartMin % term !== 0 || newEndMin % term !== 0) {
      return withCors_(
        ContentService.createTextOutput("Error: Invalid time grid").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }
    var isConflictNew = data.slice(1).some(function (row) {
      if (String(row[11]) === "Y") return false;
      if (String(row[1]).trim() !== placeNew) return false;
      if (!reservationDateMatches_(row[2], dateNew, tz)) return false;
      var exStartMin = reservationTimeToMinutes_(row[3], tz);
      var exEndMin = reservationTimeToMinutes_(row[4], tz);
      if (isNaN(exStartMin) || isNaN(exEndMin) || exEndMin <= exStartMin)
        return false;
      return intervalsOverlapMinutes_(newStartMin, newEndMin, exStartMin, exEndMin);
    });
    if (isConflictNew) {
      return withCors_(
        ContentService.createTextOutput("Conflict").setMimeType(
          ContentService.MimeType.TEXT
        )
      );
    }

    var reservationID = generateID();
    var now = new Date();
    var timestamp = Utilities.formatDate(now, "GMT+9", "yyyy-MM-dd HH:mm:ss");
    var formattedPhoneNew = formatReservationPhone_(params.phone);
    var rowData = [
      reservationID,
      params.place,
      params.date,
      params.startTime,
      params.endTime,
      params.name,
      params.group,
      formattedPhoneNew,
      params.purpose,
      params.password,
      timestamp,
      "N",
    ];
    sheet.appendRow(rowData);
    invalidateListCache_();
    return withCors_(
      ContentService.createTextOutput("Success:" + reservationID).setMimeType(
        ContentService.MimeType.TEXT
      )
    );
  } catch (error) {
    return withCors_(
      ContentService.createTextOutput("Error: " + error.toString()).setMimeType(
        ContentService.MimeType.TEXT
      )
    );
  }
}

// ==========================================
// 3. 달력 표시용 일반 데이터 조회 (GET 방식)
// ==========================================
function jsonpOrJson_(payload, callbackName) {
  if (callbackName) {
    return withCors_(
      ContentService.createTextOutput(
        callbackName + "(" + JSON.stringify(payload) + ");"
      ).setMimeType(ContentService.MimeType.JAVASCRIPT)
    );
  }
  return withCors_(
    ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
      ContentService.MimeType.JSON
    )
  );
}

function addCalendarDaysYmd_(ymd, deltaDays, tz) {
  var m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() + deltaDays);
  return Utilities.formatDate(d, tz || "Asia/Seoul", "yyyy-MM-dd");
}

function displayDateToYmd_(cellVal, tz) {
  if (cellVal == null || cellVal === "") return "";
  var tzLocal = String(tz || "Asia/Seoul").trim() || "Asia/Seoul";
  if (
    Object.prototype.toString.call(cellVal) === "[object Date]" &&
    !isNaN(cellVal.getTime())
  ) {
    return Utilities.formatDate(cellVal, tzLocal, "yyyy-MM-dd");
  }
  var s = String(cellVal).trim();
  var m = s.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) {
    var mo = ("0" + m[2]).slice(-2);
    var da = ("0" + m[3]).slice(-2);
    return m[1] + "-" + mo + "-" + da;
  }
  return "";
}

function isYmdParam_(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
}

/** fromYmd~toYmd가 있으면 그 구간, 없으면 지난달 1일~예약 가능 마지막 날 */
function getReservationList_(ss, fromYmd, toYmd) {
  var tz = timezoneString_(ss);
  var cfg = getConfigCached_();
  var today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  var rangeStart;
  var last;
  var cacheKey = CACHE_LIST_KEY_;
  if (isYmdParam_(fromYmd) && isYmdParam_(toYmd) && fromYmd <= toYmd) {
    rangeStart = fromYmd;
    last = toYmd;
    cacheKey = CACHE_LIST_KEY_ + "_" + rangeStart + "_" + last;
  } else {
    var y = Number(today.substring(0, 4));
    var mo = Number(today.substring(5, 7)) - 1;
    if (mo < 1) {
      mo = 12;
      y -= 1;
    }
    rangeStart = y + "-" + ("0" + mo).slice(-2) + "-01";
    var openDays = Number(cfg.openDays);
    if (isNaN(openDays) || openDays < 1) openDays = CONFIG_DEFAULTS_.openDays;
    last = addCalendarDaysYmd_(today, openDays - 1, tz);
  }

  try {
    var cached = cache_().get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (ignore) {}

  var sheet = ss.getSheetByName(DB_SHEET_NAME);
  if (!sheet) return [];

  var data = sheet.getDataRange().getDisplayValues();
  var result = data
    .slice(1)
    .filter(function (row) {
      if (String(row[11]) === "Y") return false;
      var ymd = displayDateToYmd_(row[2], tz);
      if (!ymd) return false;
      return ymd >= rangeStart && ymd <= last;
    })
    .map(function (row) {
      var rawName = row[5] != null ? String(row[5]) : "";
      return {
        예약번호: row[0],
        장소: row[1],
        일자: row[2],
        시작시간: row[3],
        종료시간: row[4],
        예약자:
          rawName.substring(0, 1) +
          "*" +
          (rawName.length > 2 ? rawName.substring(rawName.length - 1) : ""),
      };
    });
  try {
    cache_().put(cacheKey, JSON.stringify(result), CACHE_LIST_SEC_);
  } catch (ignore) {}
  return result;
}

function doGet(e) {
  e = e || {};
  var p = e.parameter || {};
  var cb = p.callback;
  if (p.mode === "getConfig") {
    return jsonpOrJson_(getConfigCached_(), cb);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (p.mode === "boot") {
    var cfgBoot = getConfigCached_();
    var boot = {
      maxHours: cfgBoot.maxHours,
      openDays: cfgBoot.openDays,
      hourTerm: cfgBoot.hourTerm,
      locations: cfgBoot.locations,
      reservations: getReservationList_(ss),
    };
    return jsonpOrJson_(boot, cb);
  }

  var sheet = ss.getSheetByName(DB_SHEET_NAME);
  if (!sheet) {
    return withCors_(
      ContentService.createTextOutput("Error: Sheet not found").setMimeType(
        ContentService.MimeType.TEXT
      )
    );
  }
  return jsonpOrJson_(getReservationList_(ss, p.from, p.to), cb);
}

// ==========================================
// 4. 유틸리티: 10자리 랜덤 예약 ID 생성
// ==========================================
function generateID() {
  var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  var res = "";
  for (var i = 0; i < 10; i++)
    res += chars.charAt(Math.floor(Math.random() * chars.length));
  return res;
}

/** "9:00"/"09:00" 또는 시트 시간 Date → 그날 0시부터 분 */
function reservationTimeToMinutes_(v, timeZone) {
  if (v == null || v === "") return NaN;
  var tzLocal =
    String(
      timeZone || Session.getScriptTimeZone() || "Asia/Seoul"
    ).trim() || "Asia/Seoul";
  if (
    Object.prototype.toString.call(v) === "[object Date]" &&
    !isNaN(v.getTime())
  ) {
    return (
      parseInt(Utilities.formatDate(v, tzLocal, "HH"), 10) * 60 +
      parseInt(Utilities.formatDate(v, tzLocal, "mm"), 10)
    );
  }
  var s = String(v).replace(/\s+/g, "");
  var m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return NaN;
  var hh = parseInt(m[1], 10);
  var mm = parseInt(m[2], 10);
  if (hh > 23 || mm > 59) return NaN;
  return hh * 60 + mm;
}

/** 시트 날짜 셀과 params.date (yyyy-MM-dd) 비교 */
function reservationDateMatches_(cellVal, paramYmd, timeZone) {
  if (paramYmd == null || paramYmd === "") return false;
  var p = String(paramYmd).trim();
  var tzLocal =
    String(
      timeZone || Session.getScriptTimeZone() || "Asia/Seoul"
    ).trim() || "Asia/Seoul";
  if (
    Object.prototype.toString.call(cellVal) === "[object Date]" &&
    !isNaN(cellVal.getTime())
  ) {
    return Utilities.formatDate(cellVal, tzLocal, "yyyy-MM-dd") === p;
  }
  var s = String(cellVal).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s === p;
  var d = new Date(s);
  if (!isNaN(d.getTime())) {
    return Utilities.formatDate(d, tzLocal, "yyyy-MM-dd") === p;
  }
  return false;
}

/** [ns, ne), [es, ee) 구간 겹침 — 딱 맞닿음(한쪽 종료 = 다른 쪽 시작)은 겹침 아님 */
function intervalsOverlapMinutes_(ns, ne, es, ee) {
  if (isNaN(ns) || isNaN(ne) || isNaN(es) || isNaN(ee)) return false;
  if (ne <= ns || ee <= es) return false;
  return ns < ee && ne > es;
}
