"""Export upstream log definitions for use without the training SDKs."""

from pathlib import Path

from google.protobuf.descriptor_pb2 import FileDescriptorSet
from tensorboard.compat.proto import event_pb2
from tensorboard.plugins.hparams import plugin_data_pb2 as hparams
from tensorboard.plugins.mesh import plugin_data_pb2 as mesh
from wandb.proto import wandb_internal_pb2

schemas = FileDescriptorSet()


def include(file):
    if any(schema.name == file.name for schema in schemas.file):
        return
    for dependency in file.dependencies:
        include(dependency)
    file.CopyToProto(schemas.file.add())


for module in (event_pb2, hparams, mesh, wandb_internal_pb2):
    include(module.DESCRIPTOR)

target = Path(__file__).resolve().parents[1] / "trainviewer" / "logs.pb"
target.write_bytes(schemas.SerializeToString(deterministic=True))
