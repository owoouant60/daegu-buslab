(function () {
  'use strict';

  // Fixed QR Model 2, version 6, error correction L, mask 0.
  const size = 41;
  const dataPerBlock = 68;
  const parityLength = 18;

  function multiply(left, right) {
    let value = 0;
    for (; right > 0; right >>>= 1) {
      if ((right & 1) !== 0) value ^= left;
      left = (left << 1) ^ ((left & 128) !== 0 ? 0x11d : 0);
    }
    return value;
  }

  function parity(block) {
    let polynomial = [1];
    for (let exponent = 0, power = 1; exponent < parityLength; exponent += 1, power = multiply(power, 2)) {
      const next = new Array(polynomial.length + 1).fill(0);
      for (const [index, coefficient] of polynomial.entries()) {
        next[index] ^= coefficient;
        next[index + 1] ^= multiply(coefficient, power);
      }
      polynomial = next;
    }
    const remainder = [...block, ...new Array(parityLength).fill(0)];
    for (let index = 0; index < block.length; index += 1) {
      const coefficient = remainder[index];
      for (const [term, divisor] of polynomial.entries()) remainder[index + term] ^= multiply(divisor, coefficient);
    }
    return remainder.slice(block.length);
  }

  function codewords(text) {
    const input = new TextEncoder().encode(text);
    if (input.length > 134) throw new Error('QR 주소 길이는 134바이트까지 지원합니다.');
    const bits = [];
    function append(number, width) {
      for (let index = width - 1; index >= 0; index -= 1) bits.push((number >>> index) & 1);
    }
    append(4, 4);
    append(input.length, 8);
    for (const byte of input) append(byte, 8);
    append(0, 4);
    while (bits.length % 8 !== 0) bits.push(0);
    const data = [];
    for (let index = 0; index < bits.length; index += 8) {
      data.push(bits.slice(index, index + 8).reduce((value, bit) => (value << 1) | bit, 0));
    }
    for (let index = 0; data.length < dataPerBlock * 2; index += 1) data.push(index % 2 ? 17 : 236);
    const blocks = [data.slice(0, dataPerBlock), data.slice(dataPerBlock)];
    const correction = blocks.map(parity);
    const interleaved = [];
    for (let index = 0; index < dataPerBlock; index += 1) interleaved.push(blocks[0][index], blocks[1][index]);
    for (let index = 0; index < parityLength; index += 1) interleaved.push(correction[0][index], correction[1][index]);
    return interleaved;
  }

  function modules(text) {
    const data = codewords(text);
    const matrix = Array.from({ length: size }, () => new Array(size).fill(null));
    function set(x, y, active) {
      if (x >= 0 && x < size && y >= 0 && y < size) matrix[y][x] = active;
    }
    for (let index = 0; index < size; index += 1) {
      set(6, index, index % 2 === 0);
      set(index, 6, index % 2 === 0);
    }
    for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4; dy <= 4; dy += 1) {
        for (let dx = -4; dx <= 4; dx += 1) {
          const distance = Math.max(Math.abs(dx), Math.abs(dy));
          set(x + dx, y + dy, distance !== 2 && distance !== 4);
        }
      }
    }
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) set(34 + dx, 34 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
    const format = 0x77c4;
    const formatBit = index => ((format >>> index) & 1) === 1;
    for (let index = 0; index <= 5; index += 1) set(8, index, formatBit(index));
    set(8, 7, formatBit(6));
    set(8, 8, formatBit(7));
    set(7, 8, formatBit(8));
    for (let index = 9; index < 15; index += 1) set(14 - index, 8, formatBit(index));
    for (let index = 0; index < 8; index += 1) set(size - 1 - index, 8, formatBit(index));
    for (let index = 8; index < 15; index += 1) set(8, size - 15 + index, formatBit(index));
    set(8, size - 8, true);

    let offset = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let index = 0; index < size; index += 1) {
        const y = upward ? size - 1 - index : index;
        for (const x of [right, right - 1]) {
          if (matrix[y][x] !== null) continue;
          const bit = (((data[offset >>> 3] ?? 0) >>> (7 - (offset & 7))) & 1) === 1;
          matrix[y][x] = bit !== ((x + y) % 2 === 0);
          offset += 1;
        }
      }
      upward = !upward;
    }
    return matrix;
  }

  function draw(canvas, text) {
    const matrix = modules(text);
    const ctx = canvas.getContext('2d');
    const scale = 4;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#141f33';
    matrix.forEach((row, y) => row.forEach((bit, x) => {
      if (bit) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    }));
  }

  if (typeof module !== 'undefined') module.exports = { modules };
  else globalThis.StationQR = { draw };
}());
