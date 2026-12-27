import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/*
 * Sizing contract: each size variant owns its height (`h-8` sm, `h-9`
 * default/icon, `h-10` lg) with a matching `min-h-*` floor so wrapped text
 * can only grow the button, never shrink it. There is deliberately no
 * blanket 44px mobile minimum here or in globals.css — compact controls are
 * the default at every width; genuinely large targets are opted into per
 * call site (e.g. `size="lg"` or a full-width primary).
 */
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-semibold transition-[background-color,color,border-color,box-shadow,transform] duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 active:translate-y-px [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-sm shadow-primary/15 hover:bg-[var(--primary-hover)] active:bg-[var(--primary-active)]",
        destructive:
          "bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90",
        outline:
          "border border-input bg-background shadow-xs hover:bg-accent hover:text-accent-foreground",
        secondary:
          "bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
        success:
          "bg-success text-success-foreground shadow-xs hover:bg-success/90",
        /*
         * Tonal variants. A row of grey text buttons ("Adjust", "Transfer",
         * "View product") made every action look equally unimportant and,
         * worse, equally destructive. These carry meaning without the weight of
         * a filled primary button: soft = ordinary edit action, info = read-only
         * or navigational, warning = something that changes stock or money,
         * destructiveOutline = removal that is still reversible.
         */
        soft: "bg-primary/10 text-primary hover:bg-primary/15",
        info: "bg-info/10 text-info hover:bg-info/20 border border-info/25",
        warning:
          "bg-warning/15 text-warning-foreground dark:text-warning hover:bg-warning/25 border border-warning/30",
        "destructive-outline":
          "border border-destructive/40 text-destructive hover:bg-destructive/10",
      },
      size: {
        default: "h-9 min-h-9 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 min-h-8 rounded-md px-3 text-xs has-[>svg]:px-2.5",
        lg: "h-10 min-h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-9 min-h-9",
        "icon-sm": "size-8 min-h-8",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    loading?: boolean;
  };

function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size }), className);
  // Slot requires exactly one child, so `asChild` must not render a sibling
  // spinner. Loading links are rendered with the spinner inside the anchor.
  if (asChild) {
    return (
      <Slot
        data-slot="button"
        data-size={size ?? 'default'}
        className={classes}
        aria-busy={loading || undefined}
        {...props}
      >
        {children}
      </Slot>
    );
  }
  return (
    <button
      data-slot="button"
      data-size={size ?? 'default'}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
      {children}
    </button>
  );
}

export { Button, buttonVariants };
