export const inr = (x) => "₹" + Math.round(x).toLocaleString("en-IN");
export const pct = (x) => (x * 100).toFixed(0) + "%";

export const HUB_COLORS = {
  Mumbai: "#0072B2",
  "Delhi NCR": "#D55E00",
  Bengaluru: "#009E73",
  Chennai: "#CC79A7",
  Hyderabad: "#E69F00",
  Kolkata: "#56B4E9",
};
