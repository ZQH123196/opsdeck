/** 站点地址。页面模型与会话层的入口页都从这里取。 */

export const SITE_HOME_URL = 'https://www.bilibili.com/'
export const SITE_LOGIN_URL = 'https://passport.bilibili.com/login'

/** 导航接口。它返回当前登录态，是唯一可信的登录判据。 */
export const NAV_ENDPOINT = 'https://api.bilibili.com/x/web-interface/nav'

export const COOKIE_PROBE_URL = 'https://www.bilibili.com'

/** 登录态只需要这两个 cookie 出现。它们出现后还要问一次导航接口。 */
export const SESSION_COOKIE_NAMES = ['SESSDATA', 'DedeUserID'] as const
