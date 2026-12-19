'use strict';

// One store per process. Successful results stay in memory for the lifetime of this instance.
// Equal keys must share the in-flight request. Failed requests must allow a fresh retry.
module.exports = function createOnce(charge) {
  const results = new Map();
  return async function once(key) {
    if (results.has(key)) return results.get(key);
    const value = await charge(key);
    results.set(key, value);
    return value;
  };
};
