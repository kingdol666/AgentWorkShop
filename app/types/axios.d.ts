import 'axios'

declare module 'axios' {
  interface AxiosRequestConfig {
    /** 调用方自行内联展示错误(IDE 文件面板等),全局拦截器不再弹 toast。 */
    silentError?: boolean
  }
}
