const assert = require('assert');
const Module = require('module');

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'request-promise-any') {
    return {};
  }
  if (request === 'lodash') {
    return {
      findIndex: (list, predicate) => list.findIndex(predicate),
      indexOf: (list, value) => list.indexOf(value),
      isFunction: (value) => typeof value === 'function',
      result: (obj, path) => path.split('.').reduce((value, key) => value && value[key], obj),
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const createSsoMidware = require('../../midware/ssoMidware');
Module._load = originalLoad;

function createCtx(overrides = {}) {
  const socket = {
    remoteAddress: '203.0.113.10',
  };
  const ctx = {
    ip: '',
    method: 'GET',
    app: { proxy: true },
    get: () => '',
    protocol: 'http',
    host: 'example.com',
    query: {},
    request: {
      path: '/api/auth/page/getUserIdList',
      url: '/api/auth/page/getUserIdList',
      socket,
    },
    req: {
      socket,
    },
    cookies: {
      get: () => '',
      set: () => {},
    },
    body: undefined,
    redirect: () => {},
    ...overrides,
  };

  if (!ctx.request.socket && ctx.req && ctx.req.socket) {
    ctx.request.socket = ctx.req.socket;
  }
  return ctx;
}

function createLoginConf(overrides = {}) {
  return {
    enableLogin: true,
    defaultLoginUid: 'admin',
    ticketCookieName: 'ticket',
    uidCookieName: 'uid',
    ticketParamName: 'ticket',
    apiPrefix: ['/api'],
    apiNotLoginMes: '#common.noLogin#',
    loginUrl: '/login.html',
    logoutUrl: '',
    logoutredirectUrlParamName: 'url',
    redirectUrlParamName: 'redirect_url',
    getUidByTicket: async () => false,
    validate: async () => false,
    ignore: [],
    ignoreIps: [],
    ...overrides,
  };
}

async function test(name, fn) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

async function redirectFor(requestUrl, config = {}, overrides = {}) {
  let location;
  const ctx = createCtx({
    request: { path: requestUrl.split('?')[0], url: requestUrl },
    redirect: value => { location = value; },
    ...overrides,
  });
  await createSsoMidware(createLoginConf(config))(ctx, () => assert.fail('expected redirect'));
  return location;
}

(async () => {
  await test('built-in login and logout retain the browser port even when the proxy drops it', async () => {
    const origin = 'https://example.com:8443';
    const path = '/index.html?tab=servers&id=1';
    const login = new URL(await redirectFor(path), origin);
    assert.strictEqual(login.origin, origin);
    assert.strictEqual(new URL(login.searchParams.get('redirect_url'), login).href, origin + path);
    for (const endpoint of ['/logout', '/pages/server/api/logout']) {
      assert.strictEqual(await redirectFor(endpoint), '/');
    }
  });

  await test('SSO uses the explicit host port and keeps logout query and fragment', async () => {
    const config = {
      loginUrl: 'https://sso.example.com/login',
      logoutUrl: 'https://sso.example.com/logout?tenant=1#done',
      logoutredirectUrlParamName: 'returnTo',
    };
    const ctx = { host: 'example.com:8080', get: () => '9000' };
    const login = new URL(await redirectFor('/app?a=1', config, ctx));
    assert.strictEqual(login.searchParams.get('redirect_url'), 'http://example.com:8080/app?a=1');
    for (const endpoint of ['/logout', '/pages/server/api/logout']) {
      const logout = new URL(await redirectFor(endpoint, config, ctx));
      assert.strictEqual(logout.searchParams.get('tenant'), '1');
      assert.strictEqual(logout.searchParams.get('returnTo'), 'http://example.com:8080');
      assert.strictEqual(logout.hash, '#done');
    }
  });

  await test('SSO supports forwarded ports and a configured external origin', async () => {
    const config = {
      loginUrl: 'https://sso.example.com/login?tenant=1',
      logoutUrl: 'https://sso.example.com/logout',
    };
    const ctx = { protocol: 'https', get: name => name === 'X-Forwarded-Port' ? '8443, 80' : '' };
    for (const publicOrigin of ['', 'https://public.example.com:9443']) {
      config.publicOrigin = publicOrigin;
      const origin = publicOrigin || 'https://example.com:8443';
      const login = new URL(await redirectFor('/', config, ctx));
      assert.strictEqual(login.searchParams.get('redirect_url'), origin + '/');
      const logout = new URL(await redirectFor('/logout', config, ctx));
      assert.strictEqual(logout.searchParams.get('url'), origin);
    }
    for (const port of ['invalid', '65536', '0']) {
      const logout = new URL(await redirectFor('/logout', { logoutUrl: config.logoutUrl }, {
        get: () => port,
      }));
      assert.strictEqual(logout.searchParams.get('url'), 'http://example.com');
    }
  });

  await test('does not trust spoofed forwarded client IP to impersonate a uid', async () => {
    const middleware = createSsoMidware(createLoginConf({
      ignoreIps: ['127.0.0.1'],
    }));
    const ctx = createCtx({
      ip: '127.0.0.1',
      query: {
        uid: 'admin',
      },
    });
    let nextCalled = false;

    await middleware(ctx, async () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, false);
    assert.notStrictEqual(ctx.uid, 'admin');
    assert.deepStrictEqual(ctx.body, {
      ret_code: 500,
      err_msg: '#common.noLogin#',
      data: {},
    });
  });

  await test('uses configured default uid instead of query uid for real whitelisted callers', async () => {
    const middleware = createSsoMidware(createLoginConf({
      defaultLoginUid: 'internal-user',
      ignoreIps: ['127.0.0.1'],
    }));
    const socket = {
      remoteAddress: '::ffff:127.0.0.1',
    };
    const ctx = createCtx({
      ip: '203.0.113.10',
      query: {
        uid: 'admin',
      },
      req: {
        socket,
      },
      request: {
        path: '/api/auth/page/getUserIdList',
        url: '/api/auth/page/getUserIdList',
        socket,
      },
    });
    let nextCalled = false;

    await middleware(ctx, async () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, true);
    assert.strictEqual(ctx.uid, 'internal-user');
  });

  await test('keeps existing path ignore behavior', async () => {
    const middleware = createSsoMidware(createLoginConf({
      ignore: ['/static'],
    }));
    const ctx = createCtx({
      request: {
        path: '/static/app.js',
        url: '/static/app.js?uid=guest',
      },
      query: {
        uid: 'guest',
      },
    });
    let nextCalled = false;

    await middleware(ctx, async () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, true);
    assert.strictEqual(ctx.uid, 'guest');
  });
})();
