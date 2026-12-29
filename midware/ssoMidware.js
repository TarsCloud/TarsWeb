// 第三方登录相关
const request = require('request-promise-any');
const _ = require('lodash');

const { setHeaders: noCache } = require('./noCacheMidware');

module.exports = (loginConf, { homePage = '/tars.html', logger } = {}) => {
  try {
    const builtIn = loginConf.loginUrl.split(/[?#]/)[0] === '/login.html';
    const ticketParam = loginConf.ticketParamName || 'ticket';
    const ticketCookie = loginConf.ticketCookieName || 'ticket';
    const uidCookie = loginConf.uidCookieName || 'uid';
    const cookieDomainConfig = {
      path: '/',
      domain: loginConf.cookieDomain || '', // 用户cookie域
      httpOnly: false,
    };
    const cookieConfig = Object.assign({
      maxAge: 365 * 24 * 60 * 60 * 1000, // 用户cookie过期时间为1年
    }, cookieDomainConfig);

    return async (ctx, next) => {

      const path = ctx.request.path;
      const logout = path === '/logout' ||
        (ctx.method === 'GET' && (path === '/pages/server/api/logout' || path === '/api/logout'));
      // 登录中间件可能在路由的 noCacheMidware 之前直接返回。
      if (logout || path === '/' || path.endsWith('.html') || ctx.query[ticketParam] ||
          path === '/pages/server/api/login' || path === '/web/captcha') {
        noCache(ctx);
      }

      if (logout) {
        ctx.cookies.set(ticketCookie, null, cookieDomainConfig);
        ctx.cookies.set(uidCookie, null, cookieDomainConfig);
        if (logger) logger.info('[login] logout, cookies cleared');
        toLogoutPage(ctx);
      } else if (!loginConf.enableLogin) {
        ctx.uid = loginConf.defaultLoginUid || '';
        await next();
      } else if (isInPath(ctx, loginConf.ignore || [])) { // 跳过用户配置的不需要验证的url
        ctx.uid = ctx.query.uid || loginConf.defaultLoginUid;

        await next();
      } else if (isInIgnoreIps(ctx, loginConf.ignoreIps || [])) { // 跳过用户配置的白名单IP
        ctx.uid = loginConf.defaultLoginUid || '';

        await next();
      } else {
        const ticketFromQuery = ctx.query[ticketParam];
        const ticket = ticketFromQuery || ctx.cookies.get(ticketCookie) || '';
        const resolvedUid = ticketFromQuery && await getUid(ctx, ticketFromQuery);
        const uid = resolvedUid || ctx.cookies.get(uidCookie);

        if (await validate(ctx, uid, ticket)) {
          ctx.uid = uid;
          if (resolvedUid) {
            ctx.cookies.set(ticketCookie, ticket, cookieConfig);
            ctx.cookies.set(uidCookie, uid, cookieConfig);
          }

          if (isInPath(ctx, loginConf.apiPrefix)) {
            await next();
          } else if (ticketFromQuery) {
            if (logger) logger.info('[login] callback accepted, cookies written:', !!resolvedUid);
            ctx.redirect(callbackPath(ctx));
          } else {
            await next();
          }
        } else if (isInPath(ctx, loginConf.apiPrefix)) {
          ctx.body = {
            ret_code: 500,
            err_msg: loginConf.apiNotLoginMes,
            data: {}
          };
        } else {
          if (logger) logger.info('[login] redirect to login, callback:', !!ticketFromQuery, 'ticket present:', !!ticket);
          noCache(ctx);
          toLoginPage(ctx, callbackPath(ctx));
        }
      }
    };


    // 检测是否在path列表中
    function isInPath(ctx, pathList) {

      const pathname = ctx.request.path;

      const index = _.findIndex(pathList, (rule) => {
        if (!rule) {
          return false;
        }
        if (typeof rule === 'string') {
          return pathname.indexOf(rule) === 0;
        }
        if (rule instanceof RegExp) {
          return rule.test(pathname);
        }
      });

      return index > -1;
    }

    // 检测是否在IP白名单之中
    function isInIgnoreIps(ctx, ignoreIps) {
      const ip = getRemoteAddress(ctx);

      return (ignoreIps || []).map(normalizeIp).indexOf(normalizeIp(ip)) > -1;
    }

    function getRemoteAddress(ctx) {
      const req = ctx.req || {};
      const socket = req.socket || (ctx.request && ctx.request.socket) || ctx.socket || req.connection;

      return socket && socket.remoteAddress || '';
    }

    function normalizeIp(ip) {
      if (!ip) {
        return '';
      }
      ip = `${ip}`.trim();
      if (ip === 'localhost' || ip === '::1' || ip === '::ffff:127.0.0.1') {
        return '127.0.0.1';
      }
      if (ip.indexOf('::ffff:') === 0) {
        return ip.substring(7);
      }
      return ip;
    }

    // 第三方 SSO 需要绝对地址。代理未保留外部端口时可显式配置入口地址。
    function publicOrigin(ctx) {
      if (loginConf.publicOrigin) {
        return new URL(loginConf.publicOrigin).origin;
      }
      const origin = new URL(`${ctx.protocol}://${ctx.host}`);
      if (!/:\d+$/.test(ctx.host) && ctx.app.proxy) {
        const port = ctx.get('X-Forwarded-Port').split(',')[0].trim();
        if (/^\d+$/.test(port) && Number(port) > 0 && Number(port) <= 65535) {
          origin.port = port;
        }
      }
      return origin.origin;
    }

    function redirectWithCallback(ctx, target, param, callback) {
      const base = target.split('#')[0];
      const fragment = target.slice(base.length);
      const separator = base.includes('?') ? '&' : '?';
      ctx.redirect(`${base}${separator}${param}=${encodeURIComponent(callback)}${fragment}`);
    }

    // 清理已使用或失效的票据，避免再次登录时将旧票据带入回跳地址。
    function callbackPath(ctx) {
      let path = ctx.request.url;
      if (ctx.query[ticketParam] !== undefined) {
        const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));
        query.delete(ticketParam);
        const search = query.toString();
        path = ctx.request.path + (search ? '?' + search : '');
      }
      if (builtIn && path === '/') return homePage;
      return '/' + path.replace(/^[\/\\\t\r\n]+/, '');
    }

    function toLoginPage(ctx, path) {
      const callback = builtIn ? path : publicOrigin(ctx) + path;
      redirectWithCallback(ctx, loginConf.loginUrl, loginConf.redirectUrlParamName, callback);
    }

    function toLogoutPage(ctx) {
      const { logoutUrl, logoutredirectUrlParamName } = loginConf;
      if (logoutUrl) {
        redirectWithCallback(ctx, logoutUrl, logoutredirectUrlParamName, publicOrigin(ctx));
      } else if (builtIn && loginConf.enableLogin && !isInIgnoreIps(ctx, loginConf.ignoreIps)) {
        toLoginPage(ctx, homePage);
      } else {
        ctx.redirect('/');
      }
    }

    // 通过ticket获取用户信息
    async function getUid(ctx, ticket) {
      try {
        if (loginConf.getUidByTicket) {
          if (_.isFunction(loginConf.getUidByTicket)) {
            return await loginConf.getUidByTicket(ctx, ticket);
          }
          let uidInfo = '';
          if (loginConf.getUidByTicket.indexOf('?') === -1) {
            uidInfo = await request.get(`${loginConf.getUidByTicket}?${loginConf.getUidByTicketParamName}=${ticket}`);
          } else {
            uidInfo = await request.get(`${loginConf.getUidByTicket}&${loginConf.getUidByTicketParamName}=${ticket}`);
          }
          try {
            uidInfo = JSON.parse(uidInfo);
          } catch (e) {
            uidInfo = false;
          }
          if (!uidInfo) return false;
          return _.result(uidInfo, loginConf.uidKey) || false;
        }
        return false;
      } catch (e) {
        return false;
      }
    }

    // 判断是否ticket和uid是否有效
    async function validate(ctx, uid, ticket) {
      try {
        if (loginConf.validate) { // 如果没有配置校验接口，则表示此用户名直接有效直到过期
          if (_.isFunction(loginConf.validate)) {
            return await loginConf.validate(ctx, uid, ticket);
          }
          let validateRet = '';
          if (loginConf.validate.indexOf('?') === -1) {
            validateRet = await request.get(`${loginConf.validate}?${loginConf.validateTicketParamName}=${ticket}&${loginConf.validateUidParamName}=${uid}`);
          } else {
            validateRet = await request.get(`${loginConf.validate}&${loginConf.validateTicketParamName}=${ticket}&${loginConf.validateUidParamName}=${uid}`);
          }
          try {
            validateRet = JSON.parse(validateRet);
          } catch (e) {
            validateRet = false;
          }
          if (!validateRet) return false;
          const {
            validateMatch
          } = loginConf;
          for (let i = 0; i < validateMatch.length; i++) {
            if (_.result(validateRet, validateMatch[i][0]) !== validateMatch[i][1]) {
              return false;
            }
          }
          return true;
        }
        return true;
      } catch (e) {
        throw (e);
        return false;
      }
    }
  } catch (e) {
    console.error(e);
  }
};
