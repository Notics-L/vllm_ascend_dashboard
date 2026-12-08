declare module '*.css';
declare module '*.less';
declare module '*.scss';
declare module '*.sass';
declare module '*.svg';
declare module '*.png';
declare module '*.jpg';
declare module '*.jpeg';
declare module '*.gif';
declare module '*.bmp';
declare module '*.tiff';

declare namespace API {
  type CurrentUser = {
    userid?: string;
    name?: string;
    email?: string;
    avatar?: string;
    access?: string;
    permissions?: string[];
  };
}
