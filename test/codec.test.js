const { describe, it } = require('node:test');
const assert = require('node:assert');
const { inspect } = require('node:util');
const { forAll } = require('claire');
const codec = require('../lib/codec');
const defs = require('../lib/defs');
const amqp = require('./lib/data');
const { removeExplicitTypes, assertEqualModuloDefaults } = require('./lib/util');

// These just test known encodings; to generate the answers I used RabbitMQ's binary generator module.
const testCases = [
  // integers
  ['byte', { byte: 112 }, [4, 98, 121, 116, 101, 98, 112]],
  ['byte max value', { byte: 127 }, [4, 98, 121, 116, 101, 98, 127]],
  ['byte min value', { byte: -128 }, [4, 98, 121, 116, 101, 98, 128]],
  ['< -128 promoted to signed short', { short: -129 }, [5, 115, 104, 111, 114, 116, 115, 255, 127]],
  ['> 127 promoted to short', { short: 128 }, [5, 115, 104, 111, 114, 116, 115, 0, 128]],
  ['< 2^15 still a short', { short: 0x7fff }, [5, 115, 104, 111, 114, 116, 115, 127, 255]],
  ['-2^15 still a short', { short: -0x8000 }, [5, 115, 104, 111, 114, 116, 115, 128, 0]],
  ['>= 2^15 promoted to int', { int: 0x8000 }, [3, 105, 110, 116, 73, 0, 0, 128, 0]],
  ['< -2^15 promoted to int', { int: -0x8001 }, [3, 105, 110, 116, 73, 255, 255, 127, 255]],
  ['< 2^31 still an int', { int: 0x7fffffff }, [3, 105, 110, 116, 73, 127, 255, 255, 255]],
  ['>= -2^31 still an int', { int: -0x80000000 }, [3, 105, 110, 116, 73, 128, 0, 0, 0]],
  ['>= 2^31 promoted to long', { long: 0x80000000 }, [4, 108, 111, 110, 103, 108, 0, 0, 0, 0, 128, 0, 0, 0]],
  ['< -2^31 promoted to long', { long: -0x80000001 }, [4, 108, 111, 110, 103, 108, 255, 255, 255, 255, 127, 255, 255, 255]],

  // floating point
  ['float value', { double: 0.5 }, [6, 100, 111, 117, 98, 108, 101, 100, 63, 224, 0, 0, 0, 0, 0, 0]],
  ['negative float value', { double: -0.5 }, [6, 100, 111, 117, 98, 108, 101, 100, 191, 224, 0, 0, 0, 0, 0, 0]],
  // %% test some boundaries of precision?

  // string
  ['string', { string: 'boop' }, [6, 115, 116, 114, 105, 110, 103, 83, 0, 0, 0, 4, 98, 111, 111, 112]],

  // buffer -> byte array
  ['byte array from buffer', { bytes: Buffer.from([1, 2, 3, 4]) }, [5, 98, 121, 116, 101, 115, 120, 0, 0, 0, 4, 1, 2, 3, 4]],

  // boolean, void
  ['true', { bool: true }, [4, 98, 111, 111, 108, 116, 1]],
  ['false', { bool: false }, [4, 98, 111, 111, 108, 116, 0]],
  ['null', { void: null }, [4, 118, 111, 105, 100, 86]],

  // array, object
  ['array', { array: [6, true, 'foo'] }, [5, 97, 114, 114, 97, 121, 65, 0, 0, 0, 12, 98, 6, 116, 1, 83, 0, 0, 0, 3, 102, 111, 111]],
  [
    'object',
    { object: { foo: 'bar', baz: 12 } },
    [6, 111, 98, 106, 101, 99, 116, 70, 0, 0, 0, 18, 3, 102, 111, 111, 83, 0, 0, 0, 3, 98, 97, 114, 3, 98, 97, 122, 98, 12],
  ],

  // exotic types
  [
    'timestamp',
    { timestamp: { '!': 'timestamp', value: 1357212277527 } },
    [9, 116, 105, 109, 101, 115, 116, 97, 109, 112, 84, 0, 0, 1, 60, 0, 39, 219, 23],
  ],
  [
    'decimal',
    { decimal: { '!': 'decimal', value: { digits: 2345, places: 2 } } },
    [7, 100, 101, 99, 105, 109, 97, 108, 68, 2, 0, 0, 9, 41],
  ],
  ['float', { float: { '!': 'float', value: 0.1 } }, [5, 102, 108, 111, 97, 116, 102, 61, 204, 204, 205]],
  [
    'unsignedbyte',
    { unsignedbyte: { '!': 'unsignedbyte', value: 255 } },
    [12, 117, 110, 115, 105, 103, 110, 101, 100, 98, 121, 116, 101, 66, 255],
  ],
  [
    'unsignedshort',
    { unsignedshort: { '!': 'unsignedshort', value: 65535 } },
    [13, 117, 110, 115, 105, 103, 110, 101, 100, 115, 104, 111, 114, 116, 117, 255, 255],
  ],
  [
    'unsignedint',
    { unsignedint: { '!': 'unsignedint', value: 4294967295 } },
    [11, 117, 110, 115, 105, 103, 110, 101, 100, 105, 110, 116, 105, 255, 255, 255, 255],
  ],
];

function bufferToArray(b) {
  return Array.prototype.slice.call(b);
}

describe('Codec', () => {
  describe('Implicit encodings', () => {
    testCases.forEach(([name, val, expect]) => {
      it(name, () => {
        const buffer = Buffer.alloc(1000);
        const size = codec.encodeTable(buffer, val, 0);
        const result = buffer.subarray(4, size);
        assert.deepEqual(expect, bufferToArray(result));
      });
    });
  });

  describe('Numbers that are not 64-bit integers', () => {
    function reencoded(n) {
      const buffer = Buffer.alloc(32);
      const size = codec.encodeTable(buffer, { n }, 0);
      assert.strictEqual(String.fromCharCode(buffer[6]), 'd');
      return codec.decodeFields(buffer.subarray(4, size)).n;
    }

    it('encodes a fraction of at least 2^50 as a double', () => {
      assert.strictEqual(reencoded(2 ** 50 + 0.5), 2 ** 50 + 0.5);
    });

    it('encodes a number below the range as a double', () => {
      assert.strictEqual(reencoded(-1e30), -1e30);
    });

    it('encodes negative infinity as a double', () => {
      assert.strictEqual(reencoded(-Infinity), -Infinity);
    });

    it('encodes NaN as a double', () => {
      assert.ok(Number.isNaN(reencoded(NaN)));
    });
  });

  describe('Values that are not plain objects', () => {
    const warnings = [];
    process.on('warning', (warning) => warnings.push(warning));

    function roundtrip(value) {
      const buffer = Buffer.alloc(256);
      const size = codec.encodeTable(buffer, { n: value }, 0);
      return codec.decodeFields(buffer.subarray(4, size)).n;
    }

    async function deprecationsFor(typeName) {
      await new Promise(setImmediate);
      return warnings.filter((warning) => warning.code === 'AMQPLIB_UNSUPPORTED_FIELD_VALUE' && warning.message.includes(` ${typeName} `));
    }

    it('encodes a Uint8Array as a byte array, like a Buffer', () => {
      assert.deepStrictEqual(roundtrip(new Uint8Array([1, 2, 3])), Buffer.from([1, 2, 3]));
    });

    it('encodes only the bytes a Uint8Array covers', () => {
      const view = new Uint8Array(new Uint8Array([9, 1, 2, 3, 9]).buffer, 1, 3);
      assert.deepStrictEqual(roundtrip(view), Buffer.from([1, 2, 3]));
    });

    it('encodes an ArrayBuffer as a byte array', () => {
      assert.deepStrictEqual(roundtrip(new Uint8Array([1, 2, 3]).buffer), Buffer.from([1, 2, 3]));
    });

    it('encodes a SharedArrayBuffer as a byte array', () => {
      const shared = new SharedArrayBuffer(3);
      new Uint8Array(shared).set([1, 2, 3]);
      assert.deepStrictEqual(roundtrip(shared), Buffer.from([1, 2, 3]));
    });

    it('encodes only the bytes a DataView covers', () => {
      const view = new DataView(new Uint8Array([9, 1, 2, 3, 9]).buffer, 1, 3);
      assert.deepStrictEqual(roundtrip(view), Buffer.from([1, 2, 3]));
    });

    it('encodes a Date as an ISO 8601 string', () => {
      assert.strictEqual(roundtrip(new Date(Date.UTC(2027, 0, 1, 12, 30, 15, 250))), '2027-01-01T12:30:15.250Z');
    });

    it('encodes a Date nested in a table or an array', () => {
      assert.deepStrictEqual(roundtrip({ when: new Date(0) }), { when: '1970-01-01T00:00:00.000Z' });
      assert.deepStrictEqual(roundtrip([new Date(0)]), ['1970-01-01T00:00:00.000Z']);
    });

    it('still encodes an invalid Date as an empty table, and warns that it is deprecated', async () => {
      assert.deepStrictEqual(roundtrip(new Date(Number.NaN)), {});
      const [deprecation] = await deprecationsFor('invalid Date');
      assert.strictEqual(deprecation.name, 'DeprecationWarning');
      assert.match(deprecation.message, /will throw in the next major version/);
    });

    it('does not warn for a valid Date, a byte array or a plain table', async () => {
      roundtrip(new Date(0));
      roundtrip(new Uint8Array([1]));
      roundtrip(Buffer.from([1]));
      roundtrip({ nested: [1, 'two', null] });
      await new Promise(setImmediate);
      const unexpected = warnings.filter(
        (warning) => !/invalid Date|Map|Set|RegExp|Int8Array|Uint16Array|Float64Array/.test(warning.message),
      );
      assert.deepStrictEqual(unexpected, []);
    });

    for (const [typeName, value] of [
      ['Map', new Map([['a', 1]])],
      ['Set', new Set([1])],
      ['RegExp', /x/],
    ]) {
      it(`still encodes a ${typeName} as an empty table, and warns that it is deprecated`, async () => {
        assert.deepStrictEqual(roundtrip(value), {});
        assert.strictEqual((await deprecationsFor(typeName)).length, 1);
      });
    }

    for (const [typeName, value] of [
      ['Int8Array', new Int8Array([1, -2])],
      ['Uint16Array', new Uint16Array([1, 2])],
      ['Float64Array', new Float64Array([1, 2])],
    ]) {
      it(`still encodes a ${typeName} as a table of its elements, and warns that it is deprecated`, async () => {
        assert.deepStrictEqual(roundtrip(value), { 0: value[0], 1: value[1] });
        assert.strictEqual((await deprecationsFor(typeName)).length, 1);
      });
    }

    it('warns once for each type however often it is encoded', async () => {
      roundtrip(new Map());
      roundtrip({ nested: new Map() });
      assert.strictEqual((await deprecationsFor('Map')).length, 1);
    });
  });

  describe('Integers at the top of the 64-bit range', () => {
    const largestUInt64 = Buffer.from('ffffffffffffffff', 'hex');
    const largestInt64 = Buffer.from('7fffffffffffffff', 'hex');

    function encodedValue(value) {
      const buffer = Buffer.alloc(32);
      const size = codec.encodeTable(buffer, { n: value }, 0);
      return buffer.subarray(7, size);
    }

    it('encodes a received timestamp of 2^64 - 1 back to the same bytes', () => {
      const received = Buffer.concat([Buffer.from([1, 0x6e, 0x54]), largestUInt64]);
      const fields = codec.decodeFields(received);
      assert.ok(encodedValue(fields.n).equals(largestUInt64));
    });

    it('encodes an explicit timestamp of 2^64 as the largest timestamp', () => {
      assert.ok(encodedValue({ '!': 'timestamp', value: 2 ** 64 }).equals(largestUInt64));
    });

    it('encodes an explicit long of 2^63 as the largest long', () => {
      assert.ok(encodedValue({ '!': 'long', value: 2 ** 63 }).equals(largestInt64));
    });

    it('throws for an explicit timestamp above 2^64', () => {
      assert.throws(() => encodedValue({ '!': 'timestamp', value: 2 ** 64 + 4096 }), { name: 'RangeError' });
    });

    it('throws for an explicit long above 2^63', () => {
      assert.throws(() => encodedValue({ '!': 'long', value: 2 ** 63 + 2048 }), { name: 'RangeError' });
    });

    it('encodes a received message timestamp of 2^64 - 1 back to the same bytes', () => {
      const frame = defs.encodeProperties(defs.BasicProperties, 1, 0, { timestamp: 1 });
      const frameEnd = frame.length - 1;
      largestUInt64.copy(frame, frameEnd - 8);
      const received = defs.decode(defs.BasicProperties, frame.subarray(19, frameEnd));
      assert.ok(defs.encodeProperties(defs.BasicProperties, 1, 0, received).equals(frame));
    });

    it('encodes a delivery tag of 2^64 as the largest delivery tag', () => {
      const frame = defs.encodeMethod(defs.BasicAck, 1, { deliveryTag: 2 ** 64, multiple: false });
      assert.ok(frame.subarray(11, 19).equals(largestUInt64));
    });
  });

  // Whole frames
  function roundtrip_table(t) {
    const buf = Buffer.alloc(4096);
    const size = codec.encodeTable(buf, t, 0);
    const decoded = codec.decodeFields(buf.subarray(4, size)); // ignore the length-prefix
    try {
      assert.deepEqual(removeExplicitTypes(t), decoded);
    } catch {
      return false;
    }
    return true;
  }

  function roundtrips(T) {
    return forAll(T).satisfy((v) => roundtrip_table({ value: v }));
  }

  describe('Roundtrip values', () => {
    [
      amqp.Octet,
      amqp.ShortStr,
      amqp.LongStr,
      amqp.UShort,
      amqp.ULong,
      amqp.ULongLong,
      amqp.UShort,
      amqp.Short,
      amqp.Long,
      amqp.Bit,
      amqp.Decimal,
      amqp.Timestamp,
      amqp.UnsignedByte,
      amqp.UnsignedShort,
      amqp.UnsignedInt,
      amqp.Double,
      amqp.Float,
      amqp.FieldArray,
      amqp.FieldTable,
    ].forEach((T) => {
      it(`${T.toString()} roundtrip`, roundtrips(T).asTest());
    });
  });

  function roundtripMethod(Method) {
    return forAll(Method).satisfy((method) => {
      const buf = defs.encodeMethod(method.id, 0, method.fields);
      // FIXME depends on framing, ugh
      const fs1 = defs.decode(method.id, buf.subarray(11, buf.length));
      assertEqualModuloDefaults(method, fs1);
      return true;
    });
  }

  function roundtripProperties(Properties) {
    return forAll(Properties).satisfy((properties) => {
      const buf = defs.encodeProperties(properties.id, 0, properties.size, properties.fields);
      // FIXME depends on framing, ugh
      const fs1 = defs.decode(properties.id, buf.subarray(19, buf.length));
      assert.equal(properties.size, Number(buf.readBigUInt64BE(11)));
      assertEqualModuloDefaults(properties, fs1);
      return true;
    });
  }

  describe('Roundtrip methods', () => {
    amqp.methods.forEach((Method) => {
      it(`${Method.toString()} roundtrip`, roundtripMethod(Method).asTest());
    });
  });

  describe('Roundtrip properties', () => {
    amqp.properties.forEach((Properties) => {
      it(`${Properties.toString()} roundtrip`, roundtripProperties(Properties).asTest());
    });
  });

  describe('Table overflow', () => {
    const size = 32;
    const overflows = /exceeds the 32 byte encoding buffer/;
    const filledExcept = (bytes) => ({ a: 'x'.repeat(size - 4 - 7 - bytes) });

    it('throws when a string value runs past the end of the buffer', () => {
      const buffer = Buffer.alloc(size);
      assert.throws(() => codec.encodeTable(buffer, { s: 'x'.repeat(40) }, 0), { name: 'RangeError', message: overflows });
    });

    it('throws when a Buffer value runs past the end of the buffer', () => {
      const buffer = Buffer.alloc(size);
      assert.throws(() => codec.encodeTable(buffer, { b: Buffer.alloc(40) }, 0), { name: 'RangeError', message: overflows });
    });

    it('throws when a key runs past the end of the buffer', () => {
      const buffer = Buffer.alloc(size);
      const table = { ...filledExcept(2), bbbb: 1 };
      assert.throws(() => codec.encodeTable(buffer, table, 0), { name: 'RangeError', message: overflows });
    });

    it("throws when a null value's type tag lands at the end of the buffer", () => {
      const buffer = Buffer.alloc(size);
      const table = { ...filledExcept(2), b: null };
      assert.throws(() => codec.encodeTable(buffer, table, 0), { name: 'RangeError', message: overflows });
    });

    it('throws the same error when a fixed-width value lands past the end of the buffer', () => {
      const buffer = Buffer.alloc(size);
      const table = { ...filledExcept(3), b: 1 };
      assert.throws(() => codec.encodeTable(buffer, table, 0), { name: 'RangeError', message: overflows });
    });

    it('throws when a string value nested in an array runs past the end of the buffer', () => {
      const buffer = Buffer.alloc(size);
      assert.throws(() => codec.encodeTable(buffer, { a: ['x'.repeat(40)] }, 0), { name: 'RangeError', message: overflows });
    });

    it('throws when a string value nested in a table runs past the end of the buffer', () => {
      const buffer = Buffer.alloc(size);
      assert.throws(() => codec.encodeTable(buffer, { t: { s: 'x'.repeat(40) } }, 0), { name: 'RangeError', message: overflows });
    });

    it('throws from a generated encoder when headers exceed the scratch buffer', () => {
      const headers = { h: 'x'.repeat(70000) };
      assert.throws(() => defs.encodeProperties(defs.BasicProperties, 1, 0, { headers }), {
        name: 'RangeError',
        message: /exceeds the 65536 byte encoding buffer/,
      });
    });
  });

  describe('Decimal validation', () => {
    const encodeDecimal = (buffer, value) => codec.encodeTable(buffer, { d: { '!': 'decimal', value } }, 0);

    [
      { places: 1.5, digits: 12 },
      { places: 1, digits: 1.5 },
      { places: 1, digits: '1.5' },
      { places: -1, digits: 12 },
      { places: 256, digits: 12 },
      { places: 1, digits: -1 },
      { places: 1, digits: 0x100000000 },
      { places: 1, digits: 'abc' },
      { places: 1, digits: NaN },
      { places: 1, digits: undefined },
      { places: 1 },
      Object.create({ places: 1, digits: 12 }),
      null,
    ].forEach((value) => {
      it(`rejects ${inspect(value)}`, () => {
        assert.throws(() => encodeDecimal(Buffer.alloc(64), value), {
          name: 'TypeError',
          message: /Decimal value must be/,
        });
      });
    });

    [
      { places: 0, digits: 0 },
      { places: 255, digits: 0xffffffff },
      { places: '2', digits: '2345' },
    ].forEach((value) => {
      it(`encodes ${inspect(value)}`, () => {
        const buffer = Buffer.alloc(64);
        const size = encodeDecimal(buffer, value);
        const decoded = codec.decodeFields(buffer.subarray(4, size));
        const expected = { places: Number(value.places), digits: Number(value.digits) };
        assert.deepStrictEqual(decoded, { d: { '!': 'decimal', value: expected } });
      });
    });
  });

  describe('Deeply nested fields', () => {
    const depth = 10000;
    const tables = () => false;
    const arrays = () => true;
    const alternating = (level) => level % 2 === 1;

    function encodeNested(isArray) {
      const leaf = Buffer.from([0x74, 1]);
      const parts = [leaf];
      let size = leaf.length;
      for (let level = 0; level < depth; level++) {
        const header = isArray(level) ? Buffer.from([0x41, 0, 0, 0, 0]) : Buffer.from([0x46, 0, 0, 0, 0, 1, 0x78]);
        header.writeUInt32BE(size + header.length - 5, 1);
        size += header.length;
        parts.push(header);
      }
      parts.push(Buffer.from([1, 0x6b]));
      return Buffer.concat(parts.reverse());
    }

    function innermost(fields, isArray) {
      let value = fields.k;
      for (let level = depth - 1; level >= 0; level--) {
        value = isArray(level) ? value[0] : value.x;
      }
      return value;
    }

    function nestedTable(isArray) {
      let value = true;
      for (let level = 0; level < depth; level++) {
        value = isArray(level) ? [value] : { x: value };
      }
      return { k: value };
    }

    function encode(table) {
      const buffer = Buffer.alloc(131072);
      const size = codec.encodeTable(buffer, table, 0);
      return buffer.subarray(4, size);
    }

    it('encodes tables nested 10,000 deep', () => {
      assert.ok(encode(nestedTable(tables)).equals(encodeNested(tables)));
    });

    it('encodes arrays nested 10,000 deep', () => {
      assert.ok(encode(nestedTable(arrays)).equals(encodeNested(arrays)));
    });

    it('encodes alternating tables and arrays nested 10,000 deep', () => {
      assert.ok(encode(nestedTable(alternating)).equals(encodeNested(alternating)));
    });

    it('throws when a table that contains itself fills the buffer', () => {
      const table = { a: 1 };
      table.self = table;
      assert.throws(() => codec.encodeTable(Buffer.alloc(1024), table, 0), {
        name: 'RangeError',
        message: /exceeds the 1024 byte encoding buffer/,
      });
    });

    it('decodes tables nested 10,000 deep', () => {
      const fields = codec.decodeFields(encodeNested(tables));
      assert.strictEqual(innermost(fields, tables), true);
    });

    it('decodes arrays nested 10,000 deep', () => {
      const fields = codec.decodeFields(encodeNested(arrays));
      assert.strictEqual(innermost(fields, arrays), true);
    });

    it('decodes alternating tables and arrays nested 10,000 deep', () => {
      const fields = codec.decodeFields(encodeNested(alternating));
      assert.strictEqual(innermost(fields, alternating), true);
    });

    it('decodes values that follow a nested table or array', () => {
      const table = { a: [{ b: [1, { c: 2 }, []], d: 'x' }, 3], e: { f: {}, g: [[], [4]] }, h: 5 };
      const buffer = Buffer.alloc(256);
      const size = codec.encodeTable(buffer, table, 0);
      assert.deepStrictEqual(codec.decodeFields(buffer.subarray(4, size)), table);
    });
  });

  describe('Keys named __proto__', () => {
    const key = (name) => Buffer.concat([Buffer.from([Buffer.byteLength(name)]), Buffer.from(name)]);
    const sized = (tag, body) => {
      const header = Buffer.alloc(5);
      header.write(tag);
      header.writeUInt32BE(body.length, 1);
      return Buffer.concat([header, body]);
    };
    const byte = Buffer.from([0x62, 1]);

    it('decodes a string value as an own property', () => {
      const fields = codec.decodeFields(Buffer.concat([key('__proto__'), sized('S', Buffer.from('hi'))]));
      assert.deepStrictEqual(Object.keys(fields), ['__proto__']);
      assert.strictEqual(Object.getOwnPropertyDescriptor(fields, '__proto__').value, 'hi');
    });

    it('does not replace the prototype with a table value', () => {
      const fields = codec.decodeFields(Buffer.concat([key('__proto__'), sized('F', Buffer.concat([key('admin'), byte]))]));
      assert.strictEqual(Object.getPrototypeOf(fields), Object.prototype);
      assert.strictEqual(fields.admin, undefined);
      assert.deepStrictEqual(Object.getOwnPropertyDescriptor(fields, '__proto__').value, { admin: 1 });
    });

    it('does not remove the prototype with a null value', () => {
      const fields = codec.decodeFields(Buffer.concat([key('__proto__'), Buffer.from('V')]));
      assert.strictEqual(Object.getPrototypeOf(fields), Object.prototype);
      assert.strictEqual(Object.getOwnPropertyDescriptor(fields, '__proto__').value, null);
    });

    it('decodes a nested table with a byte array value followed by a numeric key', () => {
      const unprintable = sized('F', Buffer.concat([key('toString'), byte, key('valueOf'), byte]));
      const nested = sized('F', Buffer.concat([key('__proto__'), sized('x', Buffer.alloc(0)), key('0'), unprintable]));
      const fields = codec.decodeFields(Buffer.concat([key('h'), nested]));
      assert.strictEqual(Object.getPrototypeOf(fields.h), Object.prototype);
      assert.deepStrictEqual(Object.keys(fields.h), ['0', '__proto__']);
      assert.deepStrictEqual(fields.h[0], { toString: 1, valueOf: 1 });
    });

    it('encodes a decoded table back to the same bytes', () => {
      const encoded = Buffer.concat([key('__proto__'), sized('F', Buffer.concat([key('admin'), byte])), key('a'), byte]);
      const buffer = Buffer.alloc(64);
      const size = codec.encodeTable(buffer, codec.decodeFields(encoded), 0);
      assert.ok(buffer.subarray(4, size).equals(encoded));
    });
  });

  describe('Tables with a key named !', () => {
    const key = (name) => Buffer.concat([Buffer.from([Buffer.byteLength(name)]), Buffer.from(name)]);
    const sized = (tag, body) => {
      const header = Buffer.alloc(5);
      header.write(tag);
      header.writeUInt32BE(body.length, 1);
      return Buffer.concat([header, body]);
    };
    const string = (text) => sized('S', Buffer.from(text));
    const byte = (n) => Buffer.from([0x62, n]);
    const table = (...entries) => sized('F', Buffer.concat(entries));
    const array = (...elements) => sized('A', Buffer.concat(elements));
    const timestamp = (hex) => Buffer.concat([Buffer.from('T'), Buffer.from(hex, 'hex')]);

    const unknownType = table(key('!'), string('bogus'), key('value'), byte(10));
    const knownType = table(key('!'), string('long'), key('value'), byte(5), key('note'), string('x'));

    function encode(fields) {
      const buffer = Buffer.alloc(256);
      const size = codec.encodeTable(buffer, fields, 0);
      return buffer.subarray(4, size);
    }

    it('decodes a nested table as an explicit table', () => {
      const fields = codec.decodeFields(Buffer.concat([key('x'), unknownType]));
      assert.deepStrictEqual(fields, { x: { '!': 'table', value: { '!': 'bogus', value: 10 } } });
    });

    it('decodes a table in an array as an explicit table', () => {
      const fields = codec.decodeFields(Buffer.concat([key('x'), array(byte(1), unknownType)]));
      assert.deepStrictEqual(fields, { x: [1, { '!': 'table', value: { '!': 'bogus', value: 10 } }] });
    });

    it('decodes a table inside an explicit table as an explicit table', () => {
      const fields = codec.decodeFields(Buffer.concat([key('x'), table(key('!'), unknownType)]));
      const inner = { '!': 'table', value: { '!': 'bogus', value: 10 } };
      assert.deepStrictEqual(fields, { x: { '!': 'table', value: { '!': inner } } });
    });

    it('decodes a nested table without the key as a plain table', () => {
      const fields = codec.decodeFields(Buffer.concat([key('x'), table(key('value'), byte(10))]));
      assert.deepStrictEqual(fields, { x: { value: 10 } });
    });

    it('decodes the key at the top level as an ordinary key', () => {
      const fields = codec.decodeFields(Buffer.concat([key('!'), string('bogus'), key('value'), byte(10)]));
      assert.deepStrictEqual(fields, { '!': 'bogus', value: 10 });
    });

    it('decodes a timestamp and a table that looks like one differently', () => {
      const lookalike = table(key('!'), string('timestamp'), key('value'), byte(5));
      const fields = codec.decodeFields(Buffer.concat([key('real'), timestamp('0000000000000005'), key('lookalike'), lookalike]));
      assert.deepStrictEqual(fields.real, { '!': 'timestamp', value: 5 });
      assert.deepStrictEqual(fields.lookalike, { '!': 'table', value: { '!': 'timestamp', value: 5 } });
    });

    it('encodes an explicit table as a table', () => {
      const encoded = encode({ x: { '!': 'table', value: { '!': 'bogus', value: 10 } } });
      assert.ok(encoded.equals(Buffer.concat([key('x'), unknownType])));
    });

    it('encodes an explicit object as a table', () => {
      const encoded = encode({ x: { '!': 'object', value: { '!': 'bogus', value: 10 } } });
      assert.ok(encoded.equals(Buffer.concat([key('x'), unknownType])));
    });

    it('throws when the value of an explicit table is not a table', () => {
      for (const value of [[1], null, 'text', 5, Buffer.alloc(1), undefined]) {
        assert.throws(() => encode({ x: { '!': 'table', value } }), {
          name: 'TypeError',
          message: 'The value of an explicit table must be a table',
        });
      }
    });

    it('encodes a decoded table with an unknown type name back to the same bytes', () => {
      const received = Buffer.concat([key('x'), unknownType]);
      assert.ok(encode(codec.decodeFields(received)).equals(received));
    });

    it('encodes a decoded table with a known type name back to the same bytes', () => {
      const received = Buffer.concat([key('x'), knownType]);
      assert.ok(encode(codec.decodeFields(received)).equals(received));
    });

    it('encodes a copy of a decoded table back to the same bytes', () => {
      const received = Buffer.concat([key('x'), array(unknownType, table(key('y'), knownType))]);
      const copy = JSON.parse(JSON.stringify(codec.decodeFields(received)));
      assert.ok(encode(copy).equals(received));
    });
  });

  describe("Values tagged 'L'", () => {
    const key = (name) => Buffer.concat([Buffer.from([Buffer.byteLength(name)]), Buffer.from(name)]);
    const long = (n) => {
      const value = Buffer.alloc(9);
      value.write('L');
      value.writeBigInt64BE(n, 1);
      return value;
    };

    it('decodes a signed 64-bit integer, as RabbitMQ does', () => {
      const fields = codec.decodeFields(Buffer.concat([key('neg'), long(-5000000000n), key('pos'), long(5000000000n)]));
      assert.deepStrictEqual(fields, { neg: -5000000000, pos: 5000000000 });
    });

    it('decodes a signed 64-bit integer in an array', () => {
      const values = Buffer.concat([long(-5000000000n), long(5000000000n)]);
      const array = Buffer.alloc(5);
      array.write('A');
      array.writeUInt32BE(values.length, 1);
      const fields = codec.decodeFields(Buffer.concat([key('a'), array, values]));
      assert.deepStrictEqual(fields, { a: [-5000000000, 5000000000] });
    });
  });

  describe('Truncated field tables', () => {
    const key = (name) => Buffer.concat([Buffer.from([Buffer.byteLength(name)]), Buffer.from(name)]);
    const sized = (tag, claimed, body) => {
      const header = Buffer.alloc(5);
      header.write(tag);
      header.writeUInt32BE(claimed, 1);
      return Buffer.concat([header, body]);
    };
    const truncated = { name: 'RangeError', message: /Truncated field table/ };

    it('throws instead of returning a shortened string', () => {
      assert.throws(() => codec.decodeFields(Buffer.concat([key('a'), sized('S', 5, Buffer.from('hi'))])), truncated);
    });

    it('throws instead of returning a shortened byte array', () => {
      assert.throws(() => codec.decodeFields(Buffer.concat([key('a'), sized('x', 3, Buffer.from([1]))])), truncated);
    });

    it('throws instead of inventing a boolean from a missing byte', () => {
      assert.throws(() => codec.decodeFields(Buffer.concat([key('a'), Buffer.from('t')])), truncated);
    });

    it('throws when a nested table claims more bytes than are present', () => {
      const nested = sized('F', 10, Buffer.concat([key('b'), Buffer.from([0x74, 1])]));
      assert.throws(() => codec.decodeFields(Buffer.concat([key('a'), nested])), truncated);
    });

    it('throws when a nested array claims more bytes than are present', () => {
      const nested = sized('A', 10, Buffer.from([0x74, 1]));
      assert.throws(() => codec.decodeFields(Buffer.concat([key('a'), nested])), truncated);
    });

    it('throws when an array element would read past the end of the array', () => {
      const array = sized('A', 1, Buffer.from('t'));
      const fields = Buffer.concat([key('a'), array, key('b'), Buffer.from([0x74, 0])]);
      assert.throws(() => codec.decodeFields(fields), truncated);
    });

    it('throws when a key is truncated', () => {
      assert.throws(() => codec.decodeFields(Buffer.from([5, 0x61, 0x62])), truncated);
    });

    it('throws when a value has no type tag', () => {
      assert.throws(() => codec.decodeFields(key('a')), truncated);
    });
  });
});
