import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../utils/cn";

export type PageWidth = "wide" | "form";

type PageLayoutProps = HTMLAttributes<HTMLElement> & {
  children: ReactNode;
  width?: PageWidth;
};

/* Every page renders through one layout so the content width is managed in a
 * single place: `wide` for data-dense surfaces, `form` for editable forms. */
export function PageLayout({ children, width = "wide", className, ...rest }: PageLayoutProps) {
  return (
    <section className={cn("page-flow", `page-width-${width}`, className)} {...rest}>
      {children}
    </section>
  );
}
