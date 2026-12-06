import { describe, expect, it } from "vitest";
import { isVpa, upiPayLink } from "./upi";

describe("UPI pay links", () => {
  it("builds a standard pay link with the amount to the paisa", () => {
    expect(upiPayLink({ vpa: "vishu@okaxis", name: "Vishu", amountP: 36625, note: "Navaratri: tickets" })).toBe("upi://pay?pa=vishu%40okaxis&pn=Vishu&am=366.25&cu=INR&tn=Navaratri%20tickets");
  });
  it("refuses bad UPI IDs, zero, fractions of a paisa and over ₹1 lakh", () => {
    expect(upiPayLink({ vpa: "not-an-id", name: "A", amountP: 100 })).toBeNull();
    expect(upiPayLink({ vpa: "a@ok", name: "A", amountP: 0 })).toBeNull();
    expect(upiPayLink({ vpa: "a@okaxis", name: "A", amountP: 10.5 })).toBeNull();
    expect(upiPayLink({ vpa: "a@okaxis", name: "A", amountP: 1_00_000_01 })).toBeNull();
  });
  it("strips odd characters from names and notes", () => {
    expect(upiPayLink({ vpa: "a.b-c_1@ybl", name: "Arjun <script>", amountP: 100, note: "a&b=c?" })).toBe("upi://pay?pa=a.b-c_1%40ybl&pn=Arjun%20script&am=1.00&cu=INR&tn=a%26bc");
  });
  it("validates UPI IDs", () => {
    expect(["ab@okicici", "first.last@paytm", "9876543210@ybl"].every(isVpa)).toBe(true);
    expect(["@ybl", "ab@", "a b@ok", "ab@12"].some(isVpa)).toBe(false);
  });
});
