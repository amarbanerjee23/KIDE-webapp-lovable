import * as React from "react";

import { Button, type ButtonProps } from "@/components/ui/button";

export interface FileTriggerButtonProps extends Omit<ButtonProps, "type" | "asChild"> {
  accept?: string;
  multiple?: boolean;
  onFileSelect?: (file: File) => void;
  onFilesSelect?: (files: FileList) => void;
  inputProps?: Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    | "type"
    | "accept"
    | "multiple"
    | "disabled"
    | "onChange"
    | "tabIndex"
    | "aria-hidden"
    | "className"
  >;
}

const FileTriggerButton = React.forwardRef<HTMLButtonElement, FileTriggerButtonProps>(
  (
    {
      accept,
      multiple,
      disabled,
      onClick,
      onFileSelect,
      onFilesSelect,
      inputProps,
      children,
      ...buttonProps
    },
    ref,
  ) => {
    const fileInputRef = React.useRef<HTMLInputElement>(null);

    const handleClick: React.MouseEventHandler<HTMLButtonElement> = (event) => {
      onClick?.(event);
      if (!event.defaultPrevented && !disabled) {
        fileInputRef.current?.click();
      }
    };

    const handleChange: React.ChangeEventHandler<HTMLInputElement> = (event) => {
      const files = event.target.files;
      const file = files?.[0];
      if (files && files.length > 0) {
        onFilesSelect?.(files);
      }
      if (file) {
        onFileSelect?.(file);
      }
      event.target.value = "";
    };

    return (
      <>
        <Button ref={ref} type="button" disabled={disabled} onClick={handleClick} {...buttonProps}>
          {children}
        </Button>
        <input
          {...inputProps}
          ref={fileInputRef}
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          onChange={handleChange}
        />
      </>
    );
  },
);
FileTriggerButton.displayName = "FileTriggerButton";

export { FileTriggerButton };
