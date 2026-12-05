import assert from 'node:assert/strict';
import test from 'node:test';
import { validateLogoData } from './school-logo.js';

test('school logo data accepts PNG/JPEG/WebP signatures and optional absence', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const jpeg = Buffer.from('ffd8ff00', 'hex').toString('base64');
  const webp = Buffer.from('524946460000000057454250', 'hex').toString('base64');
  assert.equal(validateLogoData(`data:image/png;base64,${png}`), `data:image/png;base64,${png}`);
  assert.equal(validateLogoData(`data:image/jpeg;base64,${jpeg}`), `data:image/jpeg;base64,${jpeg}`);
  assert.equal(validateLogoData(`data:image/webp;base64,${webp}`), `data:image/webp;base64,${webp}`);
  assert.equal(validateLogoData(undefined), undefined);
});

test('school logo data rejects unsupported and mislabeled payloads', () => {
  assert.throws(() => validateLogoData('data:image/svg+xml;base64,PHN2Zz4='), /PNG, JPEG, atau WebP/);
  assert.throws(() => validateLogoData('data:image/png;base64,AA=='), /tidak cocok/);
});
