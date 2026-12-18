import { i18n } from "./index";
import { TransNoContext, type TransProps } from "@lingui/react/server";

/**
 * Runtime behind the `<Trans>` macro (wired by `runtimeConfigModule` in lingui.config.ts). It reads
 * the global Lingui instance instead of a React context: the language never changes while a page is
 * alive (switching reloads it), so no provider is needed in the app, in the prerender or in tests.
 * Do not import this file by hand: write `import { Trans } from "@lingui/react/macro"`.
 */
export function Trans(props: TransProps) {
  return <TransNoContext {...props} lingui={{ i18n }} />;
}
