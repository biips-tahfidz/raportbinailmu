import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasRole,
  parseHomeroomClassIds,
  parseRoles,
  parseTeachingAssignments
} from './user-roles.js';

test('user roles accept multiple valid roles and reject empty or invalid selections', () => {
  const roles = parseRoles(['principal', 'subject_teacher', 'principal']);
  assert.deepEqual(roles, ['principal', 'subject_teacher']);
  assert.equal(hasRole(roles, 'subject_teacher'), true);
  assert.throws(() => parseRoles([]), /minimal satu peran/);
  assert.throws(() => parseRoles(['student']), /tidak valid/);
});

test('teaching assignments normalize IDs and discard duplicate class-subject pairs', () => {
  assert.deepEqual(
    parseTeachingAssignments([
      { classId: '2', subjectId: 7 },
      { classId: 2, subjectId: '7' },
      { classId: 3, subjectId: 7 }
    ]),
    [
      { classId: 2, subjectId: 7 },
      { classId: 3, subjectId: 7 }
    ]
  );
  assert.throws(
    () => parseTeachingAssignments([{ classId: 0, subjectId: 1 }]),
    /tidak valid/
  );
});

test('homeroom assignments normalize IDs and reject invalid classes', () => {
  assert.deepEqual(parseHomeroomClassIds(['2', 2, 4]), [2, 4]);
  assert.throws(() => parseHomeroomClassIds([0]), /tidak valid/);
});
