from fastapi.testclient import TestClient


def client_for(tmp_path, monkeypatch):
    monkeypatch.setenv("TODO_DB_PATH", str(tmp_path / "todos.db"))
    from app import main
    main.DB_PATH = tmp_path / "todos.db"
    return TestClient(main.app)


def test_crud_validation_and_stats(tmp_path, monkeypatch):
    c = client_for(tmp_path, monkeypatch)
    assert c.get("/api/v1/health").json() == {"status": "ok"}
    assert c.get("/api/v1/health").headers["x-frame-options"] == "DENY"
    assert c.post("/api/v1/todos", json={"title": " "}).status_code == 422
    a = c.post("/api/v1/todos", json={"title": "  Buy milk  ", "category": " Home ", "priority": "high", "due_date": "2000-01-01"})
    assert a.status_code == 201 and a.json()["title"] == "Buy milk" and a.json()["category"] == "Home"
    b = c.post("/api/v1/todos", json={"title": "Call", "completed": True}).json()
    assert c.get("/api/v1/todos", params={"status": "active"}).json()["stats"] == {"total": 2, "completed": 1, "active": 1, "overdue": 1}
    assert len(c.get("/api/v1/todos", params={"search": "milk", "priority": "high"}).json()["items"]) == 1
    assert c.get("/api/v1/todos", params={"sort": "title_asc"}).json()["items"][0]["title"] == "Buy milk"
    assert c.patch(f"/api/v1/todos/{a.json()['id']}", json={"due_date": None}).json()["due_date"] is None
    assert c.get(f"/api/v1/todos/{b['id']}").status_code == 200
    assert c.get("/api/v1/todos/999").status_code == c.patch("/api/v1/todos/999", json={"title": "x"}).status_code == c.delete("/api/v1/todos/999").status_code == 404
    assert c.post("/api/v1/todos/bulk/complete", json={"completed": False}).json() == {"updated": 2}
    assert c.delete("/api/v1/todos/completed").json() == {"deleted": 0}
    assert c.delete(f"/api/v1/todos/{a.json()['id']}").status_code == 204


def test_sql_injection_and_bulk_delete(tmp_path, monkeypatch):
    c = client_for(tmp_path, monkeypatch)
    title = "'; DROP TABLE todos; --"
    assert c.post("/api/v1/todos", json={"title": title}).json()["title"] == title
    c.post("/api/v1/todos", json={"title": "done", "completed": True})
    assert c.get("/api/v1/todos").json()["stats"]["total"] == 2
    assert c.delete("/api/v1/todos/completed").json() == {"deleted": 1}
