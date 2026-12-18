/**
 * LSP SymbolKind preferences for ranking workspace/document symbols (see LSP 3.17).
 */
const KIND_BONUS: Readonly<Record<number, number>> = {
  6: 45, // Method
  9: 45, // Constructor
  12: 50, // Function
  23: 40, // Struct
  5: 15, // Class
  10: 10, // Enum
  13: 0, // Variable
  11: -5, // Interface
  26: -25, // TypeParameter
}

export function symbolKindBonus(kind: number): number {
  return KIND_BONUS[kind] ?? 5
}
