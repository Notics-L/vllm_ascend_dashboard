import { LocaleModule } from "@/utils/i18n/LocaleModule";
import type { LocaleMessages } from "@/utils/i18n/types";

class ExceptionNotFoundLocale extends LocaleModule {
  readonly namespace = "exception";
  readonly file = "not-found";
  readonly description = "404 异常页";

  protected readonly zhCN: LocaleMessages = {
    "pages.404.subTitle": "抱歉，您访问的页面不存在。",
    "pages.404.buttonText": "返回首页",
  };

  protected readonly enUS: LocaleMessages = {
    "pages.404.subTitle": "Sorry, the page you visited does not exist.",
    "pages.404.buttonText": "Back Home",
  };
}

export default new ExceptionNotFoundLocale();
