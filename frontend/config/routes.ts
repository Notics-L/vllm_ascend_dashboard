/**
 * @name umi 的路由配置
 * @doc https://umijs.org/docs/guides/routes
 */
export default [
  {
    path: '/user',
    layout: false,
    routes: [
      {
        path: '/user/login',
        name: 'login',
        component: './user/login',
      },
      {
        path: '/user/register',
        name: 'register',
        component: './user/register',
      },
      {
        path: '/user',
        redirect: '/user/login',
      },
      {
        name: '404',
        component: './exception/404',
        path: '/user/*',
      },
    ],
  },
  {
    path: '/home',
    name: 'home',
    icon: 'home',
    component: './home',
  },
  {
    name: 'system',
    icon: 'setting',
    path: '/system',
    access: 'system.users:manage',
    routes: [
      {
        path: '/system',
        redirect: '/system/users',
      },
      {
        name: 'users',
        icon: 'team',
        path: '/system/users',
        access: 'system.users:manage',
        component: './system/users',
      },
      {
        name: 'auth',
        icon: 'safetyCertificate',
        path: '/system/auth',
        access: 'system.auth:manage',
        component: './system/auth',
      },
      {
        name: 'config',
        icon: 'control',
        path: '/system/config',
        access: 'system.config:view',
        component: './system/config',
      },
    ],
  },
  {
    path: '/',
    redirect: '/home',
  },
  {
    component: './exception/404',
    path: '/*',
  },
];
