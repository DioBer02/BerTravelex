'use strict';
// Nachgebauter Renault-Server (Gigya + Kamereon) für die Tests. Zählt Anmeldungen, km-Stand verstellbar.
const http = require('http');
function start(port, opts = {}) {
  const st = Object.assign({ km: 12345.4, logins: 0, cockpit: 0, password: 'rn-pw', fail: null, tokenOk: true }, opts);
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'); const f = new URLSearchParams(body);
      const j = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/accounts.login') {
        st.logins++;
        if (f.get('password') !== st.password) return j({ errorCode: 403042, errorDetails: 'invalid loginID or password' });
        st.tokenOk = true; return j({ errorCode: 0, sessionInfo: { cookieValue: 'LT-' + st.logins } });
      }
      if (u.pathname === '/accounts.getAccountInfo') { if (!st.tokenOk) return j({ errorCode: 403005 }); return j({ errorCode: 0, data: { personId: 'P1' } }); }
      if (u.pathname === '/accounts.getJWT') { if (!st.tokenOk) return j({ errorCode: 403005 }); return j({ errorCode: 0, id_token: 'JWT' }); }
      if (req.headers.apikey !== 'YjkKtHmGfaceeuExUDKGxrLZGGvtVS0J' || req.headers['x-gigya-id_token'] !== 'JWT') return j({ errors: [{ errorCode: 'err.func.401' }] }, 401);
      if (u.pathname === '/commerce/v1/persons/P1') return j({ accounts: [{ accountType: 'MYRENAULT', accountStatus: 'ACTIVE', accountId: 'A1' }] });
      if (u.pathname === '/commerce/v1/accounts/A1/vehicles') return j({ vehicleLinks: [{ vin: 'VF1TEST' }] });
      if (u.pathname === '/commerce/v1/accounts/A1/kamereon/kca/car-adapter/v1/cars/VF1TEST/cockpit') {
        st.cockpit++;
        if (st.fail) return j({ errors: [{ errorCode: st.fail }] }, 503);
        return j({ data: { attributes: { totalMileage: st.km } } });
      }
      if (u.pathname === '/commerce/v1/accounts/A1/kamereon/kca/car-adapter/v1/cars/VF1TEST/location') {
        st.location = (st.location || 0) + 1;
        if (!st.parkedAt) return j({ errors: [{ errorCode: 'err.func.wired.notFound' }] }, 404);
        return j({ data: { attributes: { gpsLatitude: 1, gpsLongitude: 2, lastUpdateTime: st.parkedAt } } });
      }
      j({ errors: [{ errorCode: 'not.found' }] }, 404);
    });
  });
  return new Promise((r) => srv.listen(port, () => r({ srv, st })));
}
module.exports = { start };
