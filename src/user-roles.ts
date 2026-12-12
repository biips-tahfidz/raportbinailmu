export const availableRoles = [
  'subject_teacher',
  'homeroom_teacher',
  'principal'
] as const;

export type Role = (typeof availableRoles)[number];

export interface TeachingAssignment {
  classId: number;
  subjectId: number;
}

export function parseRoles(value: unknown): Role[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('Pilih minimal satu peran untuk pengguna.');
  }
  const roles = value.filter((role): role is Role =>
    typeof role === 'string' && availableRoles.includes(role as Role)
  );
  if (roles.length !== value.length) {
    throw new Error('Peran pengguna tidak valid.');
  }
  return [...new Set(roles)];
}

export function parseTeachingAssignments(value: unknown): TeachingAssignment[] {
  if (!Array.isArray(value)) {
    throw new Error('Pilihan kelas dan mata pelajaran tidak valid.');
  }
  const assignments = value.map((assignment) => {
    if (typeof assignment !== 'object' || assignment === null) {
      throw new Error('Pilihan kelas dan mata pelajaran tidak valid.');
    }
    const item = assignment as Record<string, unknown>;
    const classId =
      typeof item.classId === 'number' || typeof item.classId === 'string'
        ? Number(item.classId)
        : Number.NaN;
    const subjectId =
      typeof item.subjectId === 'number' || typeof item.subjectId === 'string'
        ? Number(item.subjectId)
        : Number.NaN;
    if (!Number.isSafeInteger(classId) || classId < 1 ||
        !Number.isSafeInteger(subjectId) || subjectId < 1) {
      throw new Error('Pilihan kelas dan mata pelajaran tidak valid.');
    }
    return { classId, subjectId };
  });
  const unique = new Map(
    assignments.map((assignment): [string, TeachingAssignment] => [
      `${assignment.classId}:${assignment.subjectId}`,
      assignment
    ])
  );
  return [...unique.values()];
}

export function parseHomeroomClassIds(value: unknown): number[] {
  if (!Array.isArray(value)) {
    throw new Error('Pilihan kelas wali kelas tidak valid.');
  }
  const classIds = value.map((item) => {
    const classId = Number(item);
    if (!Number.isSafeInteger(classId) || classId < 1) {
      throw new Error('Pilihan kelas wali kelas tidak valid.');
    }
    return classId;
  });
  return [...new Set(classIds)];
}

export function hasRole(userRoles: readonly Role[], role: Role): boolean {
  return userRoles.includes(role);
}
