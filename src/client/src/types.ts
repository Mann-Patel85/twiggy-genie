export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  diet: DietType;
  allergens: string[];
  budget: number;
}

export interface ToolCallTrace {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  durationMs: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolCallTrace[];
  streaming?: boolean;
}

export interface CartItem {
  cart_item_id: string;
  dish_id: string;
  name: string;
  veg_type: string;
  spice_level: number;
  price: number;
  quantity: number;
  line_total: number;
}

export interface CartState {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  exceeds_budget: boolean;
  requires_high_value_confirm: boolean;
}

export interface Order {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItem[];
  total: number;
  eta_minutes: number;
  delivery_address: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  created_at: string;
  updated_at: string;
}
