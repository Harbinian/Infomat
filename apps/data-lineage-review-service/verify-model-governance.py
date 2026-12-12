"""Run the model-governance Compose verification on its own Windows loopback port."""

import ipaddress
import json
import msvcrt
from pathlib import Path
import socket
import subprocess
import sys

DOCKER = ["docker", "--context", "desktop-linux"]
PROJECT = "infomat-model-governance-check"
NETWORKS = {key: f"{PROJECT}-{key}" for key in ("default", "review-api")}
VOLUME = f"{PROJECT}-review-data"
PORT = 19993
RELEASE = (
    Path(__file__).resolve().parents[2]
    / "artifacts/data-lineage-review-service/architecture/model-governance-20261130"
)
# Protect the SQL Server LAN even when its Windows interface is disconnected.
# Replace the documentation subnet with the local SQL network before preflight.
SQL_LAN = "192.0.2.0/24"


def capture(command):
    output = subprocess.check_output(command, encoding="utf-8-sig")
    return output.strip()


def compose(*args):
    return [*DOCKER, "compose", "-p", PROJECT, "-f", str(RELEASE / "isolated.compose.json"), *args]


def project_ids(resource):
    filters = ["--filter", f"label=com.docker.compose.project={PROJECT}"]
    if resource == "network":
        return capture([*DOCKER, "network", "ls", "-q", *filters]).split()
    return capture([*DOCKER, "ps", "-aq", *filters]).split()


def load_subnets():
    config = json.loads(capture(compose("config", "--format", "json")))
    if set(config["services"]) != {"api", "review"} or set(config["networks"]) != set(NETWORKS):
        raise ValueError("隔离配置的服务或网桥范围与模型治理验证不符。")
    if config.get("volumes", {}).get("review-data", {}).get("name") != VOLUME:
        raise ValueError("隔离配置须使用模型治理验证的专用数据卷。")

    expected_ports = [(PORT, "127.0.0.1", 3093)]
    for name, service in config["services"].items():
        ports = [(int(p["published"]), p.get("host_ip"), p["target"]) for p in service.get("ports", [])]
        if ports != (expected_ports if name == "review" else []) or service.get("network_mode"):
            raise ValueError(f"隔离服务 {name} 的端口或网络模式不符合验证范围。")
        for mount in service.get("volumes", []):
            if mount.get("read_only"):
                continue
            if mount.get("type") != "volume" or mount.get("source") != "review-data":
                raise ValueError(f"隔离服务 {name} 的可写挂载须使用专用数据卷。")

    subnets = {}
    for key, name in NETWORKS.items():
        network = config["networks"][key]
        if (
            network.get("name") != name
            or network.get("external")
            or network.get("driver", "bridge") != "bridge"
            or bool(network.get("internal")) != (key == "review-api")
        ):
            raise ValueError(f"网桥 {name} 的名称或隔离配置无效。")
        allocation = network.get("ipam", {}).get("config", [])
        if len(allocation) != 1 or not allocation[0].get("subnet"):
            raise ValueError(f"请为网桥 {name} 明确指定一个 IPv4 子网。")
        subnets[name] = ipaddress.IPv4Network(allocation[0]["subnet"])
    return subnets


def read_windows_routes():
    query = (
        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"
        "$ErrorActionPreference='Stop';"
        "ConvertTo-Json -Compress -InputObject @(Get-NetRoute -AddressFamily IPv4 "
        "| Select-Object DestinationPrefix,InterfaceAlias)"
    )
    routes = json.loads(capture(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", query]))
    return [
        (f"Windows 路由 {route['InterfaceAlias']}", route["DestinationPrefix"])
        for route in routes
        if route["DestinationPrefix"] != "0.0.0.0/0"
    ]


def check_overlaps(subnets, existing):
    protected = [(label, ipaddress.ip_network(prefix)) for label, prefix in existing]
    for name, subnet in subnets.items():
        for label, other in protected:
            if subnet.version == other.version and subnet.overlaps(other):
                raise ValueError(f"网段冲突。{name} {subnet} 与 {label} {other} 重叠。")
        protected.append((name, subnet))


def preflight(subnets):
    containers = project_ids("container")
    if containers:
        items = json.loads(capture([*DOCKER, "inspect", *containers]))
        for container in items:
            service = container["Config"].get("Labels", {}).get("com.docker.compose.service")
            if service not in {"api", "review"} or container["State"]["Status"] not in {"created", "exited"}:
                raise ValueError(f"验证项目有运行中或未识别的容器 {container['Name']}，请先核对。")

    existing = [("已登记的 SQL Server 网段", SQL_LAN), *read_windows_routes()]
    ids = capture([*DOCKER, "network", "ls", "-q"]).split()
    networks = json.loads(capture([*DOCKER, "network", "inspect", *ids])) if ids else []
    own_networks = []
    for network in networks:
        name = network["Name"]
        labels = network.get("Labels") or {}
        key = labels.get("com.docker.compose.network")
        owner = labels.get("com.docker.compose.project")
        if name in NETWORKS.values() or owner == PROJECT:
            if owner != PROJECT or NETWORKS.get(key) != name or network.get("Containers"):
                raise ValueError(f"网桥 {name} 的归属不符或仍有容器连接，请先核对。")
            own_networks.append(name)
            continue
        existing.extend(
            (f"Docker 网桥 {name}", allocation["Subnet"])
            for allocation in network["IPAM"].get("Config") or []
            if allocation.get("Subnet")
        )
    check_overlaps(subnets, existing)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            probe.bind(("127.0.0.1", PORT))
        except OSError as error:
            raise ValueError(f"隔离验证端口 127.0.0.1:{PORT} 无法绑定。") from error
    return bool(containers or own_networks)


def teardown():
    subprocess.run(compose("down", "--timeout", "10"), check=True)
    if project_ids("container") or project_ids("network"):
        raise ValueError("隔离验证项目仍有容器或网桥，请核对清理结果。")


def verify():
    subnets = load_subnets()
    if preflight(subnets):
        teardown()
    print("启动前检查通过。", flush=True)

    try:
        subprocess.run(compose("up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "120"), check=True)
        networks = json.loads(capture([*DOCKER, "network", "inspect", *subnets]))
        actual = {
            network["Name"]: [allocation["Subnet"] for allocation in network["IPAM"]["Config"]]
            for network in networks
        }
        if actual != {name: [str(subnet)] for name, subnet in subnets.items()}:
            raise ValueError("实际网桥地址与隔离配置不符。")
        for name, subnet in subnets.items():
            print(f"{name} 使用 {subnet}。", flush=True)
        subprocess.run(["node", str(RELEASE / "contract.mjs")], check=True)
    finally:
        teardown()
        print(f"隔离容器和网桥已清理，保留数据卷 {VOLUME}。", flush=True)


def main():
    with (RELEASE / ".verification.lock").open("a+b") as lock:
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise ValueError("已有另一个模型治理隔离验证在运行。") from error
        verify()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"模型治理隔离验证失败。{error}", file=sys.stderr)
        sys.exit(1)
