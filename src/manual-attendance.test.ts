import assert from 'node:assert/strict';
import test from 'node:test';
import { parseManualAttendance, presentDays } from './manual-attendance.js';

test('manual attendance accepts one record per student and derives present days', () => {
  const parsed = parseManualAttendance(
    [
      { studentId: '4', alphaDays: '2', excusedDays: 1, sickDays: 0 },
      { studentId: 5, alphaDays: 0, excusedDays: 0, sickDays: 0 }
    ],
    '10'
  );
  assert.equal(parsed.effectiveDays, 10);
  assert.equal(presentDays(parsed.effectiveDays, parsed.records[0]!), 7);
  assert.equal(presentDays(parsed.effectiveDays, parsed.records[1]!), 10);
});

test('manual attendance rejects duplicate students and absences beyond effective days', () => {
  assert.throws(
    () => parseManualAttendance([
      { studentId: 4, alphaDays: 0, excusedDays: 0, sickDays: 0 },
      { studentId: '4', alphaDays: 0, excusedDays: 0, sickDays: 0 }
    ], 5),
    /lebih dari sekali/
  );
  assert.throws(
    () => parseManualAttendance([
      { studentId: 4, alphaDays: 3, excusedDays: 2, sickDays: 1 }
    ], 5),
    /tidak boleh melebihi/
  );
});
