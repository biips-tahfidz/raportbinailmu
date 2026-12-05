const maxLogoBytes = 1024 * 1024;

export function validateLogoData(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error('File logo tidak valid.');
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new Error('Logo harus berupa gambar PNG, JPEG, atau WebP.');
  const image = Buffer.from(match[2]!, 'base64');
  if (
    image.length === 0 ||
    image.length > maxLogoBytes ||
    image.toString('base64') !== match[2]
  ) {
    throw new Error('Ukuran logo maksimal 1 MB atau isi gambar tidak valid.');
  }
  const validSignature =
    match[1] === 'png'
      ? image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : match[1] === 'jpeg'
        ? image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff
        : image.length >= 12 &&
          image.toString('ascii', 0, 4) === 'RIFF' &&
          image.toString('ascii', 8, 12) === 'WEBP';
  if (!validSignature) throw new Error('Isi file tidak cocok dengan format gambar yang dipilih.');
  return value;
}
