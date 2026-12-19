// Offline readings are fixtures. Projections and debits use the desktop meter.
// Projects in one workspace share the account ledger. Their scenario and
// learned cost forecasts stay local, including while a session is hidden.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('../core/meter.cjs'),
      require('../core/runway.js'),
      require('../core/adapt.js')
    );
  else root.WeavePreviewMeter = build(root.WeaveMeter, root.WeaveRunway, root.WeaveAdapt);
})(globalThis, function (M, R, A) {
  'use strict';
  const { Meter } = M;
  const reserve = R.defaults().reserve;
  function create(state, clock = Date.now, pool) {
    const meters = pool?.meters ?? new Map();
    let scenario;
    function read(meter) {
      const now = clock();
      const codex = meter.provider === 'codex';
      const reading = (used_percentage, until, minutes) => ({
        used_percentage,
        resets_at: Math.floor(now / 1000) + until * 60,
        minutes,
      });
      return meter.sample(
        {
          five_hour: reading(codex ? 19 : 32, 75, 300),
          seven_day: reading(codex ? 38 : 50, 26 * 60, 10080),
        },
        now
      );
    }
    function current(provider) {
      if (provider !== 'claude' && provider !== 'codex') throw Error('구독을 확인하세요.');
      // Choosing a different simulated Claude profile swaps the pool. Do not
      // discard outstanding estimates on an edit to the project classification.
      const { kind, custom, domain } = state.routing || {};
      const key =
        provider === 'codex'
          ? 'codex'
          : JSON.stringify([kind, !!custom, kind === 'company' ? domain : '']);
      if (!meters.has(key)) {
        const meter = new Meter(provider);
        read(meter);
        meters.set(key, meter);
      }
      return meters.get(key);
    }
    function sample(provider = 'claude') {
      const ok = read(current(provider));
      if (provider === 'claude' && ok && scenario === 'cold') scenario = 'normal';
      if (ok) pool?.changed();
      return ok;
    }
    function reset() {
      if (!pool) meters.clear();
      scenario = 'normal';
      current('claude');
      current('codex');
    }
    reset();
    // Mask the fixture without replacing its ledger. Selecting another scenario
    // must never refund a previous request or change the other provider's quota.
    function setScenario(value) {
      scenario = value;
    }
    function forecast(provider, now) {
      return provider === state.provider && state.learning
        ? A.profile(state.learning, now).normal
        : undefined;
    }
    function view(provider = state.provider) {
      const meter = current(provider);
      const now = clock();
      const learned = forecast(provider, now);
      if (provider === 'claude') {
        if (scenario === 'cold') return R.project({ provider }, reserve, now, learned);
        if (scenario === 'limited') {
          const windows = {
            ...meter.windows,
            five_hour: { ...meter.windows.five_hour, used: 100 },
          };
          return R.project({ ...meter, windows, limited: true }, reserve, now, learned);
        }
      }
      return meter.view(reserve, now, learned);
    }
    function can(kind, provider = state.provider) {
      return view(provider).actions.some((action) => action.kind === kind && action.ok);
    }
    function take(kind, provider = state.provider) {
      if (!can(kind, provider)) throw Error(view(provider).why);
      const now = clock();
      current(provider).take(kind, reserve, now, forecast(provider, now));
      pool?.changed();
      return true;
    }
    return { view, take, can, setScenario, reset, sample };
  }
  return { create };
});
