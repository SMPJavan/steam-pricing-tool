import ResolveForm from "@/components/ResolveForm";

export default function HomePage() {
  return (
    <div className="stack" style={{ maxWidth: 640, margin: "32px auto" }}>
      <h1>Compare your Steam wishlist prices</h1>
      <p className="muted">
        See Steam prices and history next to key-reseller (Loaded) prices for every game on your wishlist.
      </p>
      <div className="card">
        <ResolveForm />
      </div>
      <p className="muted small">
        Your wishlist must be public: Steam → Profile → Edit Profile → Privacy Settings → set <strong>Game details</strong>{" "}
        to <strong>Public</strong>.
      </p>
    </div>
  );
}
