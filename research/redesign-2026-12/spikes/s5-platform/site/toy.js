// 30-line toy: two capability policies for claiming a role.
(function () {
  const holdForever = () => new Promise(() => {});
  function claimWithLocks(role) {
    return new Promise(resolve => {
      navigator.locks.request('role:' + role, { ifAvailable: true }, lock => {
        if (!lock) { resolve({ status: 'taken' }); return; }
        resolve({ status: 'owner' }); return holdForever();
      }).catch(e => resolve({ status: 'error', error: e.name }));
    });
  }
  window.toy = {
    // p1: single-tab fallback. Without Web Locks, assume we are alone, so the claim always succeeds.
    async claimP1(role) { if (!navigator.locks) return { status: 'owner', via: 'fallback' }; return claimWithLocks(role); },
    // p2: report exclusion unavailable. Never claim without a real exclusion primitive.
    async claimP2(role) { if (!navigator.locks) return { status: 'unsupported' }; return claimWithLocks(role); },
  };
})();
