export interface ManualAttendanceRecord {
  studentId: number;
  alphaDays: number;
  excusedDays: number;
  sickDays: number;
}

function nonNegativeInteger(value: unknown): number {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && !/^\d+$/.test(value))
  ) {
    return Number.NaN;
  }
  return Number(value);
}

export function parseManualAttendance(
  value: unknown,
  effectiveDaysValue: unknown
): { effectiveDays: number; records: ManualAttendanceRecord[] } {
  const effectiveDays = nonNegativeInteger(effectiveDaysValue);
  if (!Number.isSafeInteger(effectiveDays) || effectiveDays < 1 || effectiveDays > 400) {
    throw new Error('Hari efektif harus berupa bilangan bulat antara 1 dan 400.');
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('Daftar siswa untuk diisi absensinya tidak valid.');
  }
  const records = value.map((item): ManualAttendanceRecord => {
    if (typeof item !== 'object' || item === null) {
      throw new Error('Data absensi siswa tidak valid.');
    }
    const record = item as Record<string, unknown>;
    const studentId = nonNegativeInteger(record.studentId);
    const alphaDays = nonNegativeInteger(record.alphaDays);
    const excusedDays = nonNegativeInteger(record.excusedDays);
    const sickDays = nonNegativeInteger(record.sickDays);
    if (
      !Number.isSafeInteger(studentId) || studentId < 1 ||
      ![alphaDays, excusedDays, sickDays].every((days) =>
        Number.isSafeInteger(days) && days >= 0
      )
    ) {
      throw new Error('Jumlah absensi harus berupa bilangan bulat nol atau lebih.');
    }
    if (alphaDays + excusedDays + sickDays > effectiveDays) {
      throw new Error('Jumlah Alpha, Izin, dan Sakit tidak boleh melebihi hari efektif.');
    }
    return { studentId, alphaDays, excusedDays, sickDays };
  });
  if (new Set(records.map((record) => record.studentId)).size !== records.length) {
    throw new Error('Siswa yang sama tidak boleh tercantum lebih dari sekali.');
  }
  return { effectiveDays, records };
}

export function presentDays(
  effectiveDays: number,
  record: Pick<ManualAttendanceRecord, 'alphaDays' | 'excusedDays' | 'sickDays'>
): number {
  return effectiveDays - record.alphaDays - record.excusedDays - record.sickDays;
}
