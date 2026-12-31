import * as React from "react";

import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export interface FormFieldControlProps {
  id: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

export interface FormFieldMeta {
  labelId: string;
  descriptionId: string;
  errorId: string;
}

export interface FormFieldProps {
  id?: string;
  label: React.ReactNode;
  hideLabel?: boolean;
  labelClassName?: string;
  labelAside?: React.ReactNode;
  description?: React.ReactNode;
  error?: React.ReactNode;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
  children:
    | React.ReactNode
    | ((controlProps: FormFieldControlProps, meta: FormFieldMeta) => React.ReactNode);
}

function FormField({
  id,
  label,
  hideLabel = false,
  labelClassName,
  labelAside,
  description,
  error,
  invalid,
  describedBy,
  className,
  children,
}: FormFieldProps) {
  const generatedId = React.useId();
  const controlId = id ?? generatedId;
  const labelId = `${controlId}-label`;
  const descriptionId = `${controlId}-description`;
  const errorId = `${controlId}-error`;

  const hasError = Boolean(error);
  const ariaInvalid = invalid !== undefined ? invalid : hasError ? true : undefined;
  const describedByIds =
    [description ? descriptionId : undefined, hasError ? errorId : undefined, describedBy]
      .filter(Boolean)
      .join(" ") || undefined;

  const controlProps: FormFieldControlProps = {
    id: controlId,
    ...(ariaInvalid !== undefined ? { "aria-invalid": ariaInvalid } : {}),
    ...(describedByIds ? { "aria-describedby": describedByIds } : {}),
  };

  const meta: FormFieldMeta = {
    labelId,
    descriptionId,
    errorId,
  };

  let renderedControl: React.ReactNode;
  if (typeof children === "function") {
    renderedControl = children(controlProps, meta);
  } else if (React.isValidElement<FormFieldControlProps>(children)) {
    renderedControl = React.cloneElement(children, controlProps);
  } else {
    renderedControl = children;
  }

  const labelElement = (
    <Label id={labelId} htmlFor={controlId} className={cn(hideLabel && "sr-only", labelClassName)}>
      {label}
    </Label>
  );

  return (
    <div className={className}>
      {labelAside && !hideLabel ? (
        <div className="flex items-center justify-between gap-2">
          {labelElement}
          {labelAside}
        </div>
      ) : (
        labelElement
      )}
      {renderedControl}
      {description ? (
        <p id={descriptionId} className="mt-1 text-xs text-muted-foreground">
          {description}
        </p>
      ) : null}
      {hasError ? (
        <p id={errorId} role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export { FormField };
