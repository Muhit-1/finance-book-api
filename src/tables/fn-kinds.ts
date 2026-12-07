// The things a function row cell can show. FormulaRows live in a table's settings.
export type FnKind = 'sum' | 'avg' | 'count' | 'min' | 'max' | 'last' | 'formula';
export const FN_KIND_LIST: FnKind[] = ['sum', 'avg', 'count', 'min', 'max', 'last', 'formula'];
