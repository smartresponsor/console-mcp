import assert from "node:assert/strict";
import test from "node:test";
import { measureResponseBodyBytes } from "../dist/Infrastructure/Diagnostics/ResponseBodyMeasurement.js";

test("response metrics do not count text rejected by the encoder", () => {
  const encoded = [];
  const response = {
    write(text, encoding) {
      encoded.push(Buffer.from(text, encoding));
      return true;
    },
    end(text, encoding) {
      encoded.push(Buffer.from(text, encoding));
      return this;
    },
  };
  const metrics = measureResponseBodyBytes(response);

  assert.throws(() => response.write("é", "utf-typo"), { code: "ERR_UNKNOWN_ENCODING" });
  assert.throws(() => response.end("hello", "utf-typo"), { code: "ERR_UNKNOWN_ENCODING" });
  assert.equal(encoded.length, 0);
  assert.equal(metrics.attemptedBytes, 0);

  assert.equal(response.write("é", ""), true);
  assert.equal(response.write("é", "UTF8"), true);
  assert.equal(response.end("🙂", "utf16le"), response);
  assert.equal(metrics.attemptedBytes, 8);
});

test("response metrics match the decoded byte count for formatted Base64", () => {
  const encoded = [];
  const response = {
    write(text, encoding) {
      encoded.push(Buffer.from(text, encoding));
      return true;
    },
    end(text, encoding) {
      encoded.push(Buffer.from(text, encoding));
      return this;
    },
  };
  const metrics = measureResponseBodyBytes(response);

  assert.equal(response.write("Y Q==", "base64"), true);
  assert.equal(encoded[0].toString(), "a");
  assert.equal(metrics.attemptedBytes, 1);

  assert.equal(response.write("SG Vs\nbG8", "BASE64URL"), true);
  assert.equal(encoded[1].toString(), "Hello");
  assert.equal(metrics.attemptedBytes, 6);

  assert.equal(response.end("-_8", "base64"), response);
  assert.deepEqual([...encoded[2]], [251, 255]);
  assert.equal(metrics.attemptedBytes, 8);
});
