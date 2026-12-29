// 第三方登录相关
const request = require('request-promise-any');
const _ = require('lodash');
const url = require('url');

module.exports = (loginConf) => {
  try {
    const cookieDomainConfig = {
      domain: loginConf.cookieDomain || '', // 用户cookie域
      httpOnly: false,
    };
    const cookieConfig = Object.assign({
      maxAge: 365 * 24 * 60 * 60 * 1000, // 用户cookie过期时间为1年
    }, cookieDomainConfig);

    return async (ctx, next) => {

      // console.log(ctx.request.path);

      if (ctx.request.path === '/logout' ||
          (ctx.method === 'GET' && ctx.request.path === '/pages/server/api/logout')) {
        ctx.cookies.set(loginConf.ticketCookieName || 'ticket', null, cookieDomainConfig);
        ctx.cookies.set(loginConf.uidCookieName || 'uid', null, cookieDomainConfig);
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
        let ticket;
        let uid;
        const ticketFromQuery = ctx.query[loginConf.ticketParamName || 'ticket'];

        // console.log("ticketFromQuery:", ticketFromQuery, ctx.query);

        if (ticket = ticketFromQuery) {
          uid = await getUid(ctx, ticket);
          if (uid) {
            await ctx.cookies.set(loginConf.ticketCookieName || 'ticket', ticket, cookieConfig);
            await ctx.cookies.set(loginConf.uidCookieName || 'uid', uid, cookieConfig);
          }
        }
        if (!uid) {
          uid = ctx.cookies.get(loginConf.uidCookieName || 'uid');
        }
        if (!ticket) {
          ticket = ctx.cookies.get(loginConf.ticketCookieName || 'ticket');
        }

        ticket = ticket || '';

        // console.log("ticket:", ticket);

        if (await validate(ctx, uid, ticket)) {
          ctx.uid = uid;

          if (isInPath(ctx, loginConf.apiPrefix)) {
            await next();
          } else if (ticketFromQuery) {
            const urlObj = url.parse(ctx.request.url, true);
            delete(urlObj.query[loginConf.ticketParamName || 'ticket']);
            delete(urlObj.search);
            const redirectUrl = url.format(urlObj);
            ctx.redirect(redirectUrl);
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
          toLoginPage(ctx);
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

    function toLoginPage(ctx) {
      const { loginUrl, redirectUrlParamName } = loginConf;
      // 内置登录页使用站内路径，由浏览器保留访问时的协议、域名和端口。
      const path = ctx.request.url;
      const callback = loginUrl.split(/[?#]/)[0] === '/login.html'
        ? '/' + path.replace(/^[\/\\\t\r\n]+/, '')
        : publicOrigin(ctx) + path;
      redirectWithCallback(ctx, loginUrl, redirectUrlParamName, callback);
    }

    function toLogoutPage(ctx) {
      const { logoutUrl, logoutredirectUrlParamName } = loginConf;
      if (logoutUrl) {
        redirectWithCallback(ctx, logoutUrl, logoutredirectUrlParamName, publicOrigin(ctx));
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
