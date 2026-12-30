import {
  createContext,
  useContext,
  useMemo,
  useCallback,
  useRef,
  useLayoutEffect,
  type ReactNode,
} from "react";
import {
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type ViewStyle,
} from "react-native";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";

// Keep actions stable when a log update or an edit changes the current render.
export function useHandler<Args extends unknown[]>(fn: (...args: Args) => void) {
  const current = useRef(fn);
  useLayoutEffect(() => {
    current.current = fn;
  }, [fn]);
  return useCallback((...args: Args) => current.current(...args), []);
}
type Colors = PluginTheme["colors"];
export const Palette = createContext<Colors | null>(null);
export const useColors = () => useContext(Palette)!;
export function Row({ children, spread = false }: { children: ReactNode; spread?: boolean }) {
  const style = useMemo<ViewStyle>(
    () => ({
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: spread ? "space-between" : "flex-start",
    }),
    [spread],
  );
  return <View style={style}>{children}</View>;
}
export function Label({
  children,
  muted = false,
  large = false,
  danger = false,
}: {
  children: ReactNode;
  muted?: boolean;
  large?: boolean;
  danger?: boolean;
}) {
  const c = useColors();
  const style = useMemo(() => {
    const size = muted ? 12 : 14;
    const color = muted ? c.foregroundMuted : c.foreground;
    return {
      fontSize: large ? 18 : size,
      lineHeight: large ? 26 : 20,
      fontWeight: large ? ("600" as const) : ("400" as const),
      color: danger ? c.statusDanger : color,
      flexShrink: 1,
    };
  }, [muted, large, danger, c]);
  return (
    <Text selectable style={style}>
      {children}
    </Text>
  );
}
export function Action({
  text,
  onPress,
  icon,
  primary = false,
  disabled = false,
  selected = false,
  danger = false,
  access,
}: {
  text: string;
  onPress: () => void;
  icon?: string | { svg: string };
  primary?: boolean;
  disabled?: boolean;
  selected?: boolean;
  danger?: boolean;
  access?: string;
}) {
  const c = useColors();
  const secondary = danger ? c.statusDanger : c.foreground;
  const color = primary ? c.accentForeground : secondary;
  const accessibilityState = useMemo(() => ({ disabled, selected }), [disabled, selected]);
  const textStyle = useMemo(
    () => ({ fontSize: 13, color, fontWeight: "500" as const, flexShrink: 1 }),
    [color],
  );
  const style = useCallback(
    ({ pressed }: PressableStateCallbackType): ViewStyle => {
      const fill = selected || pressed ? c.surface2 : c.surface1;
      const opacity = pressed ? 0.75 : 1;
      return {
        minWidth: 36,
        minHeight: 36,
        justifyContent: "center",
        alignItems: "center",
        flexDirection: "row",
        gap: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: selected || primary ? c.accent : c.border,
        backgroundColor: primary ? c.accent : fill,
        paddingHorizontal: 10,
        paddingVertical: 7,
        opacity: disabled ? 0.4 : opacity,
      };
    },
    [c, primary, selected, disabled],
  );
  return (
    <Pressable
      accessibilityLabel={access ?? text}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      {icon ? <Icon icon={icon} size={text ? 16 : 19} color={color} /> : null}
      {text ? <Text style={textStyle}>{text}</Text> : null}
    </Pressable>
  );
}
const fieldStyle = { gap: 6, flexGrow: 1, minWidth: 100 };
export function Field({
  title,
  value,
  onChange,
  placeholder,
  multi = false,
}: {
  title: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  multi?: boolean;
}) {
  const c = useColors();
  const inputStyle = useMemo(
    () => ({
      borderWidth: 1,
      borderRadius: 8,
      borderColor: c.border,
      color: c.foreground,
      backgroundColor: c.surface0,
      fontSize: 14,
      minHeight: multi ? 70 : 40,
      paddingHorizontal: 11,
      paddingVertical: 9,
      textAlignVertical: multi ? ("top" as const) : ("center" as const),
    }),
    [c, multi],
  );
  return (
    <View style={fieldStyle}>
      <Label>{title}</Label>
      <TextInput
        value={value}
        accessibilityLabel={title}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={multi}
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        style={inputStyle}
      />
    </View>
  );
}
