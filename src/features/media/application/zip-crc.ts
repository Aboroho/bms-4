/**
 * CRC-32 lookup table (IEEE 802.3 polynomial, reflected) for the media ZIP
 * reader/writer. Generated once at module load; 1 KB, no dependencies.
 */
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export { CRC_TABLE };
